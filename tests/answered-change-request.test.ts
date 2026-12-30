import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import { queueEngine } from "./support/queue";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Engine, type Runtime, type Gateway } from "../server/engine";
import { Store } from "../server/store";
import { parsePr } from "../server/github";
import { tasksFor } from "../server/tasks";
import type { Snapshot, Workspace } from "../shared/model";
import { violations } from "../shared/status-invariants";
import { clock, workspace, pr, snapshot } from "./fixtures";

// Invariant 305 (an-answered-change-request-is-handled). 2026-12-07: a PR on another org's repository had
// CHANGES_REQUESTED from a review bot. The agent fixed it (a new head, a reply, 0 open threads); the bot never
// re-reviewed, so the decision stayed. Follow-up sent "Use /fix-pr for <repo>#<n> (changes requested)" three times in
// one day, each acknowledged completed with "nothing to fix". The review task's fingerprint carried the head, so the
// agent's own push made the same review a "new" condition, and an acknowledged send counted as delivered only until
// the next GitHub read, so the unchanged review went out again up to the no-progress cap.

async function fixture(t: any, w: Workspace) {
  const root = fileTempDir("follow-answered-review-");
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(w); });
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = clock; const state: Runtime = { busy: false, reason: null, archived: false };
  const observations = new Map<string, Snapshot | null>(w.prs.map(p => [p.key, p.snapshot!]));
  const sends: string[] = [];
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "recovery", contextPath: "/fixture/recovery.json" }), observe: async () => state,
    send: async (_w, _b, text) => { sends.push(text); }, label: async () => {}, arrived: async () => null,
    recoveryRuntime: async () => ({ busy: false, reason: null }) };
  const github = { observe: async (prs: any[]) => new Map(prs.map(p => { const s = observations.get(p.key); return [p.key, s ? { snapshot: { ...s, observedAt: new Date(now).toISOString() }, error: null } : { snapshot: null, error: "GitHub didn't answer" }]; })) };
  const engine = new Engine(store, github, gateway, () => now);
  await queueEngine(engine, gateway, root);
  const get = async () => (await store.snapshot()).workspaces[0];
  return { engine, sends, get, busy: (v: boolean) => { state.busy = v; }, advance: (ms: number) => { now += ms; }, now: () => now, observe: (s: Snapshot) => observations.set("example/app#1", s) };
}
type F = Awaited<ReturnType<typeof fixture>>;

const REVIEW_AT = "2026-01-01T09:00:00Z";
/** A change request from review `at` on commit `commit`, with the PR's head at `head`. No open threads. */
const requested = (head: string, commit = "first-head", at = REVIEW_AT) =>
  snapshot({ head, reviewDecision: "CHANGES_REQUESTED", changesRequested: { at, commit } });

/** Let a queued repair settle and go out; returns the sent batch's id. */
async function sendOne(f: F) {
  await f.engine.tick(); f.advance(61_000); await f.engine.tick();
  return (await f.get()).batches.find(b => b.state === "sent")?.id;
}
/** Re-read GitHub a few times over the next hours, as the worker does. */
async function rechecks(f: F, n = 4) { for (let i = 0; i < n; i++) { f.advance(30 * 60_000); await f.engine.tick(); f.advance(61_000); await f.engine.tick(); } }

test("a change request the agent answered with a push is handled: no more /fix-pr for it", async t => {
  const f = await fixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: requested("first-head") })] }));
  const id = await sendOne(f);
  assert.equal(f.sends.length, 1);
  assert.match(f.sends[0]!, /Use \/fix-pr for example\/app#1 \(changes requested\)/);
  // The agent pushes its fix and acknowledges; the reviewer doesn't re-review, so GitHub still says CHANGES_REQUESTED.
  f.observe(requested("second-head"));
  await f.engine.acknowledge("main-agent", id!, "completed", "Fixed and pushed; replied on the PR.");
  await rechecks(f);
  assert.equal(f.sends.length, 1, "the same review is never sent again");
  const w = await f.get();
  assert.ok(!tasksFor(w).some(t => t.kind === "review"), "the head moved past the review's commit");
  assert.deepEqual(violations(w, f.now()), []);
});

test("acknowledging the review's batch handles it even with no push (\"nothing to fix\")", async t => {
  const f = await fixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: requested("first-head") })] }));
  const id = await sendOne(f);
  await f.engine.acknowledge("main-agent", id!, "completed", "Nothing to fix: the requested change is already in.");
  await rechecks(f);
  assert.equal(f.sends.length, 1, "no re-dispatch for a review the agent already answered");
  assert.deepEqual(violations(await f.get(), f.now()), []);
});

test("a push the agent made before the change request does not count as answering it", async t => {
  // Review on the current head: nothing newer, so the review still asks.
  const w = workspace({ prs: [pr({ snapshot: requested("first-head", "first-head") })] });
  assert.deepEqual(tasksFor(w).map(t => t.kind), ["review"]);
});

test("a NEW review after the answer goes out again", async t => {
  const f = await fixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: requested("first-head") })] }));
  const id = await sendOne(f);
  await f.engine.acknowledge("main-agent", id!, "completed", "Nothing to fix.");
  await rechecks(f, 2);
  assert.equal(f.sends.length, 1);
  // The reviewer reviews again on the same head, newer submittedAt: a new request.
  f.observe(requested("first-head", "first-head", "2026-01-01T13:00:00Z"));
  await rechecks(f, 1);
  assert.equal(f.sends.length, 2, "a new review is new work");
  assert.match(f.sends[1]!, /changes requested/);
});

test("a NEW review on the pushed head goes out again", async t => {
  const f = await fixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: requested("first-head") })] }));
  const id = await sendOne(f);
  f.observe(requested("second-head"));
  await f.engine.acknowledge("main-agent", id!, "completed", "Fixed and pushed.");
  await rechecks(f, 2);
  assert.equal(f.sends.length, 1);
  f.observe(requested("second-head", "second-head", "2026-01-01T13:00:00Z"));
  await rechecks(f, 1);
  assert.equal(f.sends.length, 2);
});

test("open threads still go out after a push: only a thread-less change request is answered by the head", async t => {
  const w = workspace({ prs: [pr({ snapshot: { ...requested("second-head"), threads: [{ id: "thread-1", updatedAt: "2026-01-01T09:30:00Z" }] } })] });
  assert.deepEqual(tasksFor(w).map(t => t.kind), ["review"]);
});

test("an older snapshot without the review's identity keeps the old behaviour (the task still goes out)", async t => {
  const w = workspace({ prs: [pr({ snapshot: snapshot({ head: "second-head", reviewDecision: "CHANGES_REQUESTED" }) })] });
  assert.deepEqual(tasksFor(w).map(t => t.kind), ["review"]);
});

/** A GitHub node as the full read returns it, with one CHANGES_REQUESTED review by `author`. */
const node = (author: { __typename: string; login: string }, reviews: any[] = [{ state: "CHANGES_REQUESTED", submittedAt: REVIEW_AT, commit: { oid: "first-head" }, author }]) => ({
  number: 1, title: "Migration rollout", url: "https://github.com/example/app/pull/1", state: "OPEN", headRefOid: "second-head", headRefName: "feature",
  baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "CHANGES_REQUESTED",
  author: { login: "acme-dev" }, reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] },
  latestReviews: { pageInfo: { hasNextPage: false }, nodes: reviews },
  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] }, commits: { nodes: [] },
});

test("a bot's change request and a person's read the same: the requesting review's time and commit", () => {
  for (const author of [{ __typename: "Bot", login: "acme-review-bot" }, { __typename: "User", login: "acme-reviewer" }]) {
    const s = parsePr(node(author), "main", new Date(clock).toISOString(), []);
    assert.deepEqual(s.changesRequested, { at: REVIEW_AT, commit: "first-head", by: author.login }, author.__typename);
    const w = workspace({ prs: [pr({ snapshot: s })] });
    assert.deepEqual(tasksFor(w).map(t => t.kind), [], `${author.__typename}: the head moved past it`);
  }
  // Only the bot's review is people-facing-invisible: it never joins the reviewers who reviewed.
  assert.deepEqual(parsePr(node({ __typename: "Bot", login: "acme-review-bot" }), "main", "", []).reviewers?.reviewed, []);
});

test("the newest change request decides, whoever wrote it", () => {
  const s = parsePr(node({ __typename: "User", login: "acme-reviewer" }, [
    { state: "CHANGES_REQUESTED", submittedAt: "2026-01-01T08:00:00Z", commit: { oid: "zero-head" }, author: { __typename: "User", login: "acme-reviewer" } },
    { state: "CHANGES_REQUESTED", submittedAt: "2026-01-01T09:30:00Z", commit: { oid: "second-head" }, author: { __typename: "Bot", login: "acme-review-bot" } },
    { state: "APPROVED", submittedAt: "2026-01-01T10:00:00Z", commit: { oid: "second-head" }, author: { __typename: "User", login: "acme-lead" } },
  ]), "main", "", []);
  assert.deepEqual(s.changesRequested, { at: "2026-01-01T09:30:00Z", commit: "second-head", by: "acme-review-bot" });
  assert.deepEqual(tasksFor(workspace({ prs: [pr({ snapshot: s })] })).map(t => t.kind), ["review"], "the bot's request is on the head: it still asks");
});

test("the developer's Retry hands an answered change request back to the agent once more", async t => {
  const f = await fixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: requested("first-head") })] }));
  const id = await sendOne(f);
  await f.engine.acknowledge("main-agent", id!, "blocked", "Only the reviewer can clear this.", undefined, true);
  f.advance(1_000); await f.engine.tick();
  const { controlWorkspace } = await import("../server/agent-actions");
  await f.engine.store.mutate(s => { controlWorkspace(s, { workspaceId: "workspace", retryTask: "review:example/app#1" }, f.now()); });
  await f.engine.tick(); f.advance(61_000); await f.engine.tick();
  assert.equal(f.sends.length, 2, "handed back once");
  const again = (await f.get()).batches.find(b => b.state === "sent")!;
  await f.engine.acknowledge("main-agent", again.id, "completed", "Nothing to fix.");
  await rechecks(f);
  assert.equal(f.sends.length, 2, "its answer settles the review again");
});

// Invariant 383 since 2026-12-28: a reply from before the request doesn't answer it. A repair that already went out for
// that very request must not go out a second time for it, whether its agent is still at it, answered it, or ended without a word.
for (const how of ["still running", "acknowledged", "over without a word"] as const) test(`a repair ${how} for a change request doesn't start again when only older replies are left`, async t => {
  const old = { id: "T1", updatedAt: "2026-01-01T08:00:00Z", by: "acme-reviewer", answered: true, answeredAt: "2026-01-01T08:00:00Z" };
  const s: Snapshot = { ...requested("first-head"), changesRequested: { at: REVIEW_AT, commit: "first-head", by: "acme-reviewer" }, threads: [old, { id: "T2", updatedAt: REVIEW_AT, by: "acme-reviewer" }] };
  const f = await fixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: s })] }));
  const id = await sendOne(f);
  assert.equal(f.sends.length, 1);
  // The agent resolves the open thread, with no reply and no push.
  f.observe({ ...s, threads: [old] });
  if (how === "acknowledged") await f.engine.acknowledge("main-agent", id!, "completed", "Already in; resolved the thread.");
  f.busy(how === "still running");
  await rechecks(f);
  assert.equal(f.sends.length, 1);
  assert.deepEqual(violations(await f.get(), f.now()), []);
  f.busy(false);
  // A newer request is new work, though the old thread is answered.
  f.observe({ ...s, threads: [old], changesRequested: { at: new Date(f.now()).toISOString(), commit: "first-head", by: "acme-reviewer" } });
  await rechecks(f, 1);
  assert.equal(f.sends.length, 2);
});

test("a new thread after a repair for the same change request goes out, though the first reply is older than it", async t => {
  const old = { id: "T1", updatedAt: "2026-01-01T08:00:00Z", by: "acme-reviewer", answered: true, answeredAt: "2026-01-01T08:00:00Z" };
  const s: Snapshot = { ...requested("first-head"), changesRequested: { at: REVIEW_AT, commit: "first-head", by: "acme-reviewer" }, threads: [old, { id: "T2", updatedAt: REVIEW_AT, by: "acme-reviewer" }] };
  const f = await fixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: s })] }));
  const id = await sendOne(f);
  f.observe({ ...s, threads: [old] });
  await f.engine.acknowledge("main-agent", id!, "completed", "Already in; resolved the thread.");
  await rechecks(f);
  assert.equal(f.sends.length, 1);
  const added = { id: "T3", updatedAt: new Date(f.now()).toISOString(), by: "acme-reviewer" };
  f.observe({ ...s, threads: [old, added] });
  await rechecks(f, 1);
  assert.equal(f.sends.length, 2);
  // The agent replies there: that reply is newer than the request, so the request is answered.
  const replied = new Date(f.now()).toISOString();
  f.observe({ ...s, threads: [old, { ...added, updatedAt: replied, answered: true, answeredAt: replied }] });
  await f.engine.acknowledge("main-agent", (await f.get()).batches.find(b => b.state === "sent")!.id, "completed", "Replied on the thread.");
  await rechecks(f);
  assert.equal(f.sends.length, 2);
});
