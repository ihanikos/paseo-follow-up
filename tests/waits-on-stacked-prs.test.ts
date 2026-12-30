import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { testQueue } from "./support/queue";
import { parsePr } from "../server/github";
import { checksOf } from "../server/gitlab";
import { sameSnapshot } from "../server/engine";
import { CheckWatches } from "../server/check-watches";
import type { Channel } from "../server/message-queue";
import type { QueueItem } from "../shared/queue";
import { waitForChecksAnswer } from "../server/wait-for-checks";
import { mergeBlockers } from "../shared/pr-actions";
import { checksState } from "../shared/pr-status";
import { WATCH_NO_CHECKS_MS, WATCH_SETTLE_MS, checkWatchFileSchema, watchVerdict, type CheckWatch, type WatchedPr } from "../shared/check-watch";

/**
 * a-wait-ends-when-only-the-stack-is-left (invariant 876.5): on a PR stacked on an open one, Graphite's own check stays in progress
 * until the PRs below merge. A wait ended only at its time limit, held back a failure until then, and named neither.
 * Every repository, check name and number here is invented; the shapes are GitHub's.
 */
const HEAD = "5a4b3c2d1e0f5a4b3c2d1e0f5a4b3c2d1e0f5a4b";
const T0 = Date.parse("2026-05-04T09:00:00Z"), minute = 60_000, hour = 60 * minute;
const iso = (ms: number) => new Date(ms).toISOString();
type Run = Record<string, unknown>;
const run = (name: string, conclusion: string | null, id = 1): Run => ({ __typename: "CheckRun", name, status: conclusion ? "COMPLETED" : "IN_PROGRESS", conclusion, databaseId: 400 + id, startedAt: iso(T0 - minute), checkSuite: { app: { databaseId: 11 }, workflowRun: { databaseId: 70, workflow: { databaseId: 7 } } } });
const graphite = (over: Run = {}): Run => ({ __typename: "CheckRun", name: "Graphite / mergeability_check", status: "IN_PROGRESS", conclusion: null, title: "This check will pass when downstack PRs merge", databaseId: 499, startedAt: iso(T0 - minute), checkSuite: { app: { databaseId: 12 }, workflowRun: null }, ...over });
const node = (runs: Run[], head = HEAD) => ({
  number: 31, title: "Sort the seed list", url: "https://github.com/acme/garden/pull/31", state: "OPEN", updatedAt: iso(T0), headRefOid: head, headRefName: "seeds-2", baseRefName: "seeds-1",
  isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "APPROVED", mergeCommit: null, mergedAt: null, author: { login: "alice" },
  reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] }, reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
  commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: runs } } } }] },
});
const KEY = "acme/garden#31";
const snap = (runs: Run[], o: { required?: string[]; stacked?: boolean; at?: number; head?: string } = {}) => parsePr(node(runs, o.head), "main", iso(o.at ?? T0 + minute), o.required ?? ["unit"], null, o.stacked ?? true);
const pr = (runs: Run[], o: Parameters<typeof snap>[1] = {}): WatchedPr => ({ key: KEY, repo: "acme/garden", number: 31, error: null, snapshot: snap(runs, o) });
const watch = (over: Partial<CheckWatch> = {}): CheckWatch => ({ id: "w1", agentId: "a1", workspaceId: "ws1", prKey: KEY, url: "", createdAt: iso(T0), until: iso(T0 + 3 * hour), answering: false, runningHead: null, ...over });
const judge = (p: WatchedPr, w = watch(), now = T0 + minute, quiet = T0 - 60 * minute) => watchVerdict(w, p, now, quiet);

test("with only Graphite's wait for the PR below left, the wait ends and never says all checks passed", () => {
  const fire = judge(pr([run("unit", "SUCCESS"), run("lint", "SUCCESS", 2), graphite()])).fire!;
  assert.equal(fire?.kind, "stack-waits");
  assert.match(fire.text, /no check failed on 5a4b3c2 and all but Graphite \/ mergeability_check have finished; that one waits until the PR below it merges/);
  assert.doesNotMatch(fire.text, /all checks passed/);
  // After a failure that a rerun fixed, a real agent read "every other check passed" as every one but the failed.
  assert.doesNotMatch(fire.text, /every other|others/);
  // Its check asked for by the branch rules: still what it waits for, nothing else is missing.
  assert.equal(judge(pr([run("unit", "SUCCESS"), graphite()], { required: ["unit", "Graphite / mergeability_check"] })).fire?.kind, "stack-waits");
});

test("nothing that merges, marks ready or shows checks sees more than before", () => {
  for (const required of [["unit"], ["unit", "Graphite / mergeability_check"]]) {
    const s = snap([run("unit", "SUCCESS"), graphite()], { required });
    assert.equal(s.checksRunning, true); assert.equal(checksState(s), "running"); assert.equal(s.checksPending, required.length === 2);
    assert.equal(mergeBlockers({ key: KEY, repo: "acme/garden", number: 31, error: null, snapshot: s } as never).includes("Pending required checks"), required.length === 2);
  }
});

test("in a quiet workspace one of several checks finishing is no change; the last one is", () => {
  const of = (...runs: Run[]) => snap([...runs, graphite()]);
  const both = of(run("unit", null), run("lint", null, 2)), one = of(run("unit", null), run("lint", "SUCCESS", 2)), none = of(run("unit", "SUCCESS"), run("lint", "SUCCESS", 2));
  assert.equal(sameSnapshot(both, one, true), true); assert.equal(sameSnapshot(both, one), false); assert.equal(sameSnapshot(one, none, true), false);
});

test("only what is proven to wait for the PR below stops holding the wait; the rest counts and is named", () => {
  const rest: [string, Run, boolean][] = [
    ["no open PR below", graphite(), false],
    ["Graphite says something else", graphite({ title: "Checking this PR" }), true],
    ["a workflow's job of that name", graphite({ checkSuite: { app: { databaseId: 11 }, workflowRun: { databaseId: 71, workflow: { databaseId: 8 } } } }), true],
    ["another app's check", graphite({ name: "soil / report" }), true],
    ["a status without a run", { __typename: "StatusContext", context: "soil/report", state: "PENDING", description: "waiting" }, true],
  ];
  for (const [why, check, stacked] of rest) {
    const p = pr([run("unit", "SUCCESS"), check], { stacked });
    const r = judge(p); assert.equal(r.fire, null, why);
    const end = judge(p, r.next, T0 + 3 * hour + minute).fire!;
    assert.equal(end.kind, "expired"); assert.ok(end.text.includes(`the last read showed ${check.name ?? check.context} still running on 5a4b3c2`), end.text);
  }
});

test("a head just pushed waits for its own checks: Graphite's alone isn't a result", () => {
  const alone = pr([graphite()], { required: [] });
  const first = judge(alone, watch(), T0 + minute, T0);
  assert.equal(first.fire, null); assert.equal(first.next.runningHead, null, "nothing of its CI was seen running");
  const later = T0 + WATCH_NO_CHECKS_MS;
  assert.equal(judge(pr([graphite()], { required: [], at: later }), watch(), later, T0).fire?.kind, "stack-waits");
  const listed = pr([run("lint", "SUCCESS", 2), graphite()], { required: [] });
  assert.equal(judge(listed, watch(), T0 + minute, T0 + minute - WATCH_SETTLE_MS / 2).fire, null, "more jobs may still be listed");
  // A required check that never reported is said, not hidden behind the stack.
  const missing = judge(pr([run("lint", "SUCCESS", 2), graphite()])).fire!;
  assert.equal(missing.kind, "unreported"); assert.match(missing.text, /1 check passed on 5a4b3c2\. Required check unit hasn't reported/);
});

test("a failure is told at once with what still runs, required or not", () => {
  const optional = judge(pr([run("unit", null), run("lint", "FAILURE", 2), graphite()])).fire!;
  assert.equal(optional?.kind, "failed"); assert.match(optional.text, /1 check failed on 5a4b3c2: lint\. Still running: unit\./);
  assert.match(judge(pr([run("unit", "FAILURE"), run("lint", null, 2), run("docs", null, 3), graphite()])).fire!.text, /failed on 5a4b3c2: unit\. Still running: lint, docs\./);
  assert.doesNotMatch(judge(pr([run("unit", "SUCCESS"), run("lint", "FAILURE", 2), graphite()])).fire!.text, /running/, "only the stack's own is left");
  const many = judge(pr([run("unit", "FAILURE"), ...Array.from({ length: 9 }, (_, i) => run(`bed ${i + 1}`, null, i + 2))])).fire!;
  assert.match(many.text, /Still running: bed 1, bed 2, bed 3, bed 4, bed 5 and 4 more\./);
});

test("the time limit's message names what runs and what failed", () => {
  const w = watch({ told: { kind: "failed", head: HEAD, text: "", checks: ["lint"] } });
  const text = judge(pr([run("unit", null), run("lint", "FAILURE", 2), graphite()]), w, T0 + 3 * hour + minute).fire!.text;
  assert.match(text, /the last read showed unit still running on 5a4b3c2, with lint failed\./);
});

test("GitLab's jobs are named too", () => {
  assert.deepEqual(checksOf({ sha: HEAD, head_pipeline: { sha: HEAD, status: "running" } }, [{ id: 1, name: "unit", status: "running" }, { id: 2, name: "lint", status: "success" }]).runningChecks, ["unit"]);
});

const channelOf = (store: CheckWatches): Channel => { let channel!: Channel; store.attachQueue({ register: (_: string, c: Channel) => { channel = c; } } as never); return channel; };
async function bench(t: { after: (f: () => Promise<void>) => void }, over: Record<string, unknown> = {}, deliver?: () => Promise<void>) {
  const directory = await tempDir(t, "stacked-waits-");
  const w = { id: "ws1", mainAgentId: "a1", contributorAgentIds: [], enable_tracking: true, archived: false, enable_auto_sends: false, batches: [] as unknown[], prs: [pr([])], ...over };
  const at = { now: T0, status: "idle" };
  const store = trackPersistence(directory, new CheckWatches(directory, { snapshot: async () => ({ workspaces: [w] }) as never, agent: async () => ({ status: at.status, archived: false, workspaceId: "ws1" }), quietSince: () => T0 - 60 * minute, now: () => at.now }));
  const q = await testQueue(directory, deliver && { deliver: async target => { await deliver(); return target.recipients[0]!; } }); store.attachQueue(q.queue); q.queue.start();
  t.after(async () => { q.queue.stop(); });
  const read = (runs: Run[], head?: string) => { w.prs = [pr(runs, { at: at.now, head })]; };
  const pass = async (runs: Run[], head?: string) => { at.now += minute; read(runs, head); await store.evaluate(); await q.queue.idle(); };
  const call = async (runs: Run[] | null, head?: string, watches: CheckWatches = store) => { at.now += minute; return waitForChecksAnswer({ agentId: "a1", prs: ["#31"] }, { state: async () => ({ workspaces: [w] }) as never, watches, nudge: async () => { if (runs) read(runs, head); }, hostVersion: async () => "0.23.0" }); };
  return { directory, store, w, at, read, pass, call, queue: q.queue, texts: () => q.delivered.map(d => d.text) };
}

test("one failure is told once per head: a new wait is about the rest", async t => {
  const b = await bench(t);
  const busy = [run("unit", null), run("lint", null, 2), run("docs", null, 3), graphite()], one = [run("unit", null), run("lint", "FAILURE", 2), run("docs", null, 3), graphite()];
  await b.call(busy); await b.pass(one);
  assert.equal(b.texts().length, 1); assert.match(b.texts()[0]!, /lint\. Still running: unit, docs\./);
  const again = await b.call(one);
  assert.deepEqual(again.done, []); assert.deepEqual(again.waiting, [KEY]);
  assert.match(again.text, /You already know lint failed on this commit/);
  await b.pass(one); assert.equal(b.texts().length, 1, "nothing new");
  await b.pass([run("unit", null), run("lint", "FAILURE", 2), run("docs", "FAILURE", 3), graphite()]);
  assert.equal(b.texts().length, 2, "another failure is news"); assert.match(b.texts()[1]!, /2 checks failed on 5a4b3c2: lint, docs\. Still running: unit\./);
  await b.call([run("unit", null), run("lint", "FAILURE", 2), run("docs", "FAILURE", 3), graphite()]);
  await b.pass([run("unit", "SUCCESS"), run("lint", "FAILURE", 2), run("docs", "FAILURE", 3), graphite()]);
  assert.equal(b.texts().length, 3, "the rest finished"); assert.match(b.texts()[2]!, /2 checks failed on 5a4b3c2: lint, docs\. The others have finished\./);
});

test("a rerun that fails again is news", async t => {
  const b = await bench(t);
  const failed = [run("unit", null), run("lint", "FAILURE", 2), graphite()];
  assert.equal((await b.call(failed)).done[0]?.result, "failed");
  assert.deepEqual((await b.call(failed)).done, [], "the rerun isn't listed yet");
  await b.pass([run("unit", null), run("lint", null, 5), graphite()]);
  await b.pass([run("unit", null), run("lint", "FAILURE", 5), graphite()]);
  assert.equal(b.texts().length, 1); assert.match(b.texts()[0]!, /lint\. Still running: unit\./);
});

test("the failure a repair carries isn't told by the wait too, nor by the next one", async t => {
  const b = await bench(t, { enable_auto_sends: true, batches: [{ state: "sent", tasks: [{ kind: "checks", target: KEY }] }] });
  await b.call([run("unit", null), run("lint", null, 2)]);
  const failed = [run("unit", "FAILURE"), run("lint", null, 2)];
  await b.pass(failed); assert.deepEqual(b.texts(), []);
  assert.deepEqual((await b.call(failed)).done, []);
});

test("a known failure is said only of the commit a new read shows", async t => {
  const b = await bench(t);
  const failed = [run("unit", null), run("lint", "FAILURE", 2), graphite()];
  await b.call(failed);
  assert.doesNotMatch((await b.call(null)).text, /already know/, "that read didn't come: the fix may be pushed already");
  assert.match((await b.call(failed)).text, /already know lint failed/);
  const next = "c".repeat(40), again = [run("unit", null, 8), run("lint", null, 9), graphite()];
  const reply = await b.call(again, next);
  assert.deepEqual(reply.waiting, [KEY]); assert.doesNotMatch(reply.text, /already know/);
  await b.pass(again, next);
  assert.equal((await b.store.list())[0]!.told, undefined, "another commit's failure leaves the wait");
  await b.pass([run("unit", null, 8), run("lint", "FAILURE", 9), graphite()], next);
  assert.match(b.texts().at(-1)!, /1 check failed on ccccccc: lint/);
});

test("a wait that knows the failure from a repair keeps its promise: another failure and the end of the rest are sent", async t => {
  const out = { state: "sent", sentAt: iso(T0), tasks: [{ kind: "checks", target: KEY, title: "Fix required checks on acme/garden#31: unit" }] };
  const one = [run("unit", "FAILURE"), run("lint", null, 2), run("docs", null, 3)];
  const start = async (over: Record<string, unknown> = {}) => {
    const b = await bench(t, { enable_auto_sends: true, batches: [out], ...over });
    await b.call([run("unit", null), run("lint", null, 2), run("docs", null, 3)]); b.at.now = T0; await b.pass(one);
    assert.deepEqual(b.texts(), []); assert.match((await b.call(one)).text, /already know unit failed/);
    return b;
  };
  // The repair went out after the first wait began here, so the first wait is covered by it.
  const rest = await start();
  await rest.pass([run("unit", "FAILURE"), run("lint", "SUCCESS", 2), run("docs", "SUCCESS", 3)]);
  assert.match(rest.texts()[0]!, /1 check failed on 5a4b3c2: unit\. The others have finished\./);
  const second = [run("unit", "FAILURE"), run("lint", "FAILURE", 2), run("docs", null, 3)];
  const another = await start(); await another.pass(second);
  assert.match(another.texts()[0]!, /2 checks failed on 5a4b3c2: unit, lint\. Still running: docs\./);
  // Run again and failed again: the old repair isn't about that.
  const rerun = await start(); await rerun.pass([run("unit", null, 7), run("lint", null, 2), run("docs", null, 3)]);
  await rerun.pass([run("unit", "FAILURE", 7), run("lint", null, 2), run("docs", null, 3)]);
  assert.equal(rerun.texts().length, 1);
  // A repair not out when the wait began says it instead, but only when it names the new failure.
  for (const [title, sent] of [["Fix required checks on acme/garden#31: unit, lint", 0], ["Fix checks on acme/garden#31: unit, lint (lint optional, added by the developer)", 0], ["Fix required checks on acme/garden#31: unit", 1], ["Fix required checks on acme/garden#31: unit, lint (old)", 1]] as const) {
    const b = await start(); b.w.batches = [out, { state: "pending", sentAt: null, tasks: [{ kind: "checks", target: KEY, title }] }];
    await b.pass(second); assert.equal(b.texts().length, sent, title);
  }
  // The same for a PR's own agent, whose repair is kept elsewhere.
  const own = await start({ batches: [], ownerRepairs: [{ agentId: "a1", ...out, sentAt: iso(T0 + 10 * minute) }] });
  own.w.prs = []; own.at.now = T0 + 20 * minute; await own.call(one); await own.pass(second);
  assert.equal(own.texts().length, 1);
});

test("after the stack's result: silence on the same head, and passed once the PR below merged", async t => {
  const b = await bench(t);
  const left = [run("unit", "SUCCESS"), graphite()];
  await b.call([run("unit", null), graphite()]); await b.pass(left);
  assert.equal(b.texts().length, 1); assert.match(b.texts()[0]!, /waits until the PR below it merges/);
  assert.match((await b.call(left)).text, /You already had this result/);
  await b.pass(left); assert.equal(b.texts().length, 1);
  await b.store.flush();
  const saved = JSON.parse(await readFile(join(b.directory, "check-watches.json"), "utf8"));
  assert.equal(saved.watches[0].heard, undefined, "a version that doesn't know this result still reads the waits");
  await b.pass([run("unit", "SUCCESS"), graphite({ status: "COMPLETED", conclusion: "SUCCESS", title: "Mergeable" })]);
  assert.equal(b.texts().length, 2); assert.match(b.texts()[1]!, /all checks passed on 5a4b3c2\./);
});

// What the failure left out of a new wait may never hide something the agent wasn't told.
const lintFailed = [run("unit", null), run("lint", "FAILURE", 2), run("docs", null, 3), graphite()];
const lintAgain = [run("unit", null), run("lint", null, 5), run("docs", null, 3), graphite()];
const lintFailedAgain = [run("unit", null), run("lint", "FAILURE", 5), run("docs", null, 3), graphite()];

test("a failure that waits while another is being sent goes too when it says more", async t => {
  for (const [why, then, said] of [
    ["another check failed", [run("unit", null), run("lint", "FAILURE", 2), run("docs", "FAILURE", 3), graphite()], /2 checks failed on 5a4b3c2: lint, docs\. Still running: unit\./],
    ["the same check, and the others finished", [run("unit", "SUCCESS"), run("lint", "FAILURE", 2), run("docs", "SUCCESS", 3), graphite()], /1 check failed on 5a4b3c2: lint\./],
  ] as const) {
    let sends = 0;
    const b: Awaited<ReturnType<typeof bench>> = await bench(t, {}, async () => {
      if (sends++) return;
      await b.call(null); b.at.now += minute; b.read([...then]); await b.store.evaluate();
      assert.deepEqual(await b.store.list(), [], `${why}: no wait is left to say it`);
    });
    await b.call([run("unit", null), run("lint", null, 2), run("docs", null, 3), graphite()]);
    await b.pass(lintFailed); await b.queue.idle();
    assert.equal(b.texts().length, 2, why); assert.match(b.texts()[1]!, said);
    assert.doesNotMatch(why.startsWith("the same") ? b.texts()[1]! : "", /still running/i);
  }
});

test("a failure held for a busy turn is dropped when the turn's own call said as much, and one that doesn't name its checks is sent", async t => {
  for (const reply of [lintFailed, [run("unit", "SUCCESS"), run("lint", "FAILURE", 2), run("docs", "SUCCESS", 3), graphite()]]) {
    const b = await bench(t);
    await b.call([run("unit", null), run("lint", null, 2), run("docs", null, 3), graphite()]);
    b.at.status = "running"; await b.pass(lintFailed); assert.deepEqual(b.texts(), []);
    assert.equal((await b.call(reply)).done[0]?.result, "failed");
    b.at.status = "idle";
    const [held] = [...(b.queue as unknown as { items: Map<string, QueueItem> }).items.values()].filter(i => i.state === "queued"), channel = channelOf(b.store);
    assert.ok("cancel" in await channel.resolve(held!), "the reply said it");
    assert.ok("target" in await channel.resolve({ ...held!, ref: { ...held!.ref, failed: '["docs"]' } }), "the reply didn't name that one");
    const { failed: _, ...older } = held!.ref;
    assert.ok("target" in await channel.resolve({ ...held!, ref: older as typeof held.ref }), "queued without its checks: a repeat is better than a lost message");
  }
});

test("waiting again keeps it known that a failed check was run again", async t => {
  const b = await bench(t);
  await b.call(lintFailed); await b.call(lintFailed);
  await b.pass(lintAgain); await b.call(null);
  await b.pass(lintFailedAgain);
  assert.equal(b.texts().length, 1); assert.match(b.texts()[0]!, /1 check failed on 5a4b3c2: lint\. Still running: unit, docs\./);
});

test("a rerun only the tool call's own read saw counts too", async t => {
  const b = await bench(t);
  await b.call(lintFailed); await b.call(lintAgain);
  await b.pass(lintFailedAgain);
  assert.equal(b.texts().length, 1); assert.match(b.texts()[0]!, /1 check failed on 5a4b3c2: lint\./);
  // An older version kept a failure without saying whether the rest had finished: it still reads.
  await b.store.flush();
  const path = join(b.directory, "check-watches.json"), saved = JSON.parse(await readFile(path, "utf8"));
  assert.deepEqual(saved.told[0].result.checks, ["lint"]); assert.equal(typeof saved.told[0].result.finished, "boolean");
  delete saved.told[0].result.finished;
  assert.deepEqual(checkWatchFileSchema.parse(saved).told[0]!.result, saved.told[0].result);
});

test("only the failures the reply named count as heard", async t => {
  const b = await bench(t);
  const both = [run("unit", null), run("lint", "FAILURE", 2), run("docs", "FAILURE", 3), graphite()];
  // Another read lands between the verdict and the reply.
  const late = Object.assign(Object.create(b.store) as CheckWatches, { replied: async (...args: Parameters<CheckWatches["replied"]>) => { b.read(both); return b.store.replied(...args); } });
  const first = await b.call(lintFailed, undefined, late);
  assert.match(first.done[0]!.text, /1 check failed on 5a4b3c2: lint\./);
  assert.match((await b.call(both)).done[0]?.text ?? "nothing", /2 checks failed on 5a4b3c2: lint, docs\./);
});

test("a cancelled job is named as the reason when only the stack's check still runs", () => {
  const fire = judge(pr([run("unit", "SUCCESS"), run("long round", "CANCELLED", 2), graphite()], { required: ["unit", "gate"] })).fire!;
  assert.equal(fire.kind, "cancelled"); assert.match(fire.text, /1 check cancelled on 5a4b3c2: long round/); assert.match(fire.text, /Required check gate hasn't reported, so GitHub still blocks the merge/);
  assert.equal(judge(pr([run("unit", "SUCCESS"), run("long round", "CANCELLED", 2), run("docs", null, 3), graphite()], { required: ["unit", "gate"] })).fire, null, "a job still runs");
});
