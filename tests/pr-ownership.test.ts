import { testStore, rm, fileTempDir } from "./support/store-temp-dir";
import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { queueEngine } from "./support/queue";
import { Engine, type Runtime, type Gateway } from "../server/engine";
import { Store } from "../server/store";
import { parsePr } from "../server/github";
import { parseMr, threadsOf } from "../server/gitlab";
import { tasksFor } from "../server/tasks";
import { needsRepair } from "../shared/attention";
import { prPresentation } from "../shared/pr-status";
import { prTone } from "../shared/pr-tone";
import { changeRequestAnswer, developersPr, reviewAsks, threadsToFix, waitsOnReviewer } from "../shared/pr-ownership";
import { taskGone } from "../shared/send-decision";
import { sectionOf, type InboxPr } from "../shared/pr-inbox";
import type { Snapshot, Workspace } from "../shared/model";
import { violations } from "../shared/status-invariants";
import { clock, workspace, pr, snapshot } from "./fixtures";

// Invariants 381-383. Two reports (2026-12-10):
// 1. "when I open a PR and it's currently marked as 'Changes Requested' by someone else, it assumes I need to update
//    something when I'm actually waiting on them."
// 2. A review the developer left on a teammate's PR (a branch in the same repository, not a fork) was picked up as fix
//    work, and the agent pushed to the teammate's branch: push rights were read as ownership.
// Root cause: every "needs work from our agent" decision (tasksFor via `repairable` and `reviewAsks`) read only the PR's
// state, never whose PR it is or who wrote the review threads, and an answered change request counted only by a push.

async function engineFixture(t: any, w: Workspace) {
  const root = fileTempDir("follow-pr-ownership-");
  const store = testStore(Store, root); await store.mutate(s => { s.workspaces.push(w); });
  t.after(() => rm(root, { recursive: true, force: true }));
  let now = clock; const state: Runtime = { busy: false, reason: null, archived: false };
  const sends: string[] = [];
  const gateway: Gateway = { prepareRecovery: async () => ({ agentId: "recovery", contextPath: "/fixture/recovery.json" }), observe: async () => state,
    send: async (_w, _b, text) => { sends.push(text); }, label: async () => {}, arrived: async () => null,
    recoveryRuntime: async () => ({ busy: false, reason: null }) };
  const github = { observe: async (prs: any[]) => new Map(prs.map(p => [p.key, { snapshot: { ...p.snapshot, observedAt: new Date(now).toISOString() }, error: null }])) };
  const engine = new Engine(store, github, gateway, () => now);
  await queueEngine(engine, gateway, root);
  const get = async () => (await store.snapshot()).workspaces[0]!;
  const settle = async () => { for (let i = 0; i < 3; i++) { await engine.tick(); now += 61_000; } await engine.tick(); };
  return { sends, get, settle, now: () => now };
}

const REVIEW_AT = "2026-01-01T09:00:00Z";
/** A GitHub full-read node: the developer (`viewerDidAuthor`) or a teammate opened it, on a branch in the repository. */
const node = (o: { mine: boolean; threads?: any[]; reviews?: any[]; requested?: string[]; head?: string }) => ({
  number: 1, title: "Migration rollout", url: "https://github.com/example/app/pull/1", state: "OPEN", headRefOid: o.head ?? "first-head",
  headRefName: "feature", baseRefName: "main", isDraft: false, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY",
  reviewDecision: o.reviews?.some(r => r.state === "CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : "", viewerDidAuthor: o.mine,
  author: { login: o.mine ? "acme-dev" : "acme-teammate" },
  reviewRequests: { pageInfo: { hasNextPage: false }, nodes: (o.requested ?? []).map(login => ({ requestedReviewer: { __typename: "User", login } })) },
  latestReviews: { pageInfo: { hasNextPage: false }, nodes: o.reviews ?? [] },
  reviewThreads: { pageInfo: { hasNextPage: false }, nodes: o.threads ?? [] },
  commits: { nodes: [{ commit: { oid: o.head ?? "first-head", statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: [{ name: "ci", status: "COMPLETED", conclusion: "FAILURE" }] } } } }] },
});
/** An open thread: who started it, whether the developer did, and whether the developer wrote its newest comment. */
const thread = (id: string, by: string, o: { own?: boolean; lastMine?: boolean } = {}) => ({
  id, isResolved: false, first: { nodes: [{ author: { login: by }, viewerDidAuthor: !!o.own }] },
  comments: { nodes: [{ updatedAt: "2026-01-01T09:30:00Z", viewerDidAuthor: !!o.lastMine || (!!o.own && o.lastMine !== false) }] },
});
const changes = (by: string, commit = "first-head") => ({ state: "CHANGES_REQUESTED", submittedAt: REVIEW_AT, commit: { oid: commit }, author: { __typename: "User", login: by } });
const read = (n: ReturnType<typeof node>) => parsePr(n, "main", new Date(clock).toISOString(), ["ci"]);

test("report 2: the developer's review on a teammate's same-repository PR is never fix work, and nothing is sent", async t => {
  // The developer reviewed a teammate's PR (a branch in the repository itself, which they can push to) and asked for
  // changes in two threads. The PR also has a conflict and a failing required check: all the teammate's.
  const s = read(node({ mine: false, reviews: [changes("acme-dev")], threads: [thread("T1", "acme-dev", { own: true }), thread("T2", "acme-dev", { own: true })] }));
  assert.equal(s.mine, false, "viewerDidAuthor false: someone else's PR, push rights or not");
  assert.equal(s.threads.every(x => x.own), true);
  const w = workspace({ enable_auto_sends: true, prs: [pr({ snapshot: s })] });
  assert.deepEqual(tasksFor(w), [], "no review, conflict or checks repair on someone else's PR");
  assert.equal(needsRepair(w.prs[0]!), false);
  const f = await engineFixture(t, w);
  await f.settle();
  assert.deepEqual(f.sends, [], "the agent is never told to fix or push to the teammate's branch");
  assert.deepEqual(violations(await f.get(), f.now()), []);
});

test("report 2: a repair already queued for someone else's PR is gone once Follow-up knows whose it is", () => {
  const s = snapshot({ mine: false, conflict: true, threads: [{ id: "T1", updatedAt: REVIEW_AT, by: "acme-dev", own: true }] });
  const w = workspace({ prs: [pr({ snapshot: s })] });
  for (const kind of ["conflict", "review", "checks", "restack"] as const)
    assert.equal(taskGone(w, { kind, target: "example/app#1" }), true, kind);
});

test("the developer's own review comments on their own PR are never fix work", () => {
  const s = read(node({ mine: true, threads: [thread("T1", "acme-dev", { own: true })] }));
  assert.deepEqual(threadsToFix(s), []);
  assert.equal(reviewAsks(s), false);
  assert.ok(!tasksFor(workspace({ prs: [pr({ snapshot: s })] })).some(t => t.kind === "review"));
});

test("report 1: a change request on the developer's PR is something to fix until they answer it", () => {
  const s = read(node({ mine: true, reviews: [changes("acme-reviewer")], threads: [thread("T1", "acme-reviewer")] }));
  assert.equal(s.mine, true);
  assert.deepEqual(s.changesRequested?.by, "acme-reviewer");
  assert.equal(changeRequestAnswer(s), null);
  assert.equal(reviewAsks(s), true);
  assert.ok(tasksFor(workspace({ prs: [pr({ snapshot: s })] })).some(t => t.kind === "review"));
});

test("report 1: once the developer answered, it waits on the reviewer and no fix batch goes out", async t => {
  const cases: [string, Parameters<typeof node>[0], string][] = [
    ["replied on the reviewer's thread", { mine: true, reviews: [changes("acme-reviewer")], threads: [thread("T1", "acme-reviewer", { lastMine: true })] }, "replied"],
    ["asked the reviewer to review again", { mine: true, reviews: [changes("acme-reviewer")], threads: [thread("T1", "acme-reviewer")], requested: ["acme-reviewer"] }, "re-requested"],
    ["pushed after the review", { mine: true, reviews: [changes("acme-reviewer", "first-head")], head: "second-head" }, "pushed"],
  ];
  for (const [name, n, how] of cases) {
    const s = read(node(n));
    // Leave out the conflict and the failed check: only the review is in question here.
    const clean: Snapshot = { ...s, conflict: false, failedChecks: [], mergeStateStatus: "BLOCKED" };
    assert.equal(changeRequestAnswer(clean), how, name);
    assert.equal(reviewAsks(clean), false, name);
    assert.deepEqual(tasksFor(workspace({ prs: [pr({ snapshot: clean })] })), [], name);
    assert.deepEqual(prPresentation(pr({ snapshot: clean })), { label: "Waiting on acme-reviewer", tone: "neutral" }, name);
    assert.equal(prTone(pr({ snapshot: clean })), "pending", name);
    const f = await engineFixture(t, workspace({ enable_auto_sends: true, prs: [pr({ snapshot: clean })] }));
    await f.settle();
    assert.deepEqual(f.sends, [], `${name}: no fix batch`);
  }
});

test("only a reply written after the change request that stands now answers it", async t => {
  const second = { ...changes("acme-reviewer"), submittedAt: "2026-01-01T10:00:00Z" };
  // `edited`: the old reply touched after the request; it was still written before it.
  const replied = (id: string, createdAt: string | undefined, edited = createdAt) => ({ ...thread(id, "acme-reviewer", { lastMine: true }), comments: { nodes: [{ ...(createdAt ? { createdAt } : {}), updatedAt: edited ?? "2026-01-01T09:30:00Z", viewerDidAuthor: true }] } });
  const old = replied("T1", "2026-01-01T09:30:00Z"), fresh = replied("T2", "2026-01-01T10:30:00Z");
  const cases: [string, any[], "replied" | null][] = [
    ["a review with only a body, the first one's thread answered", [old], null],
    ["the old reply edited since", [replied("T1", "2026-01-01T09:30:00Z", "2026-01-01T11:00:00Z")], null],
    ["its own thread answered too", [old, fresh], "replied"],
    ["its own thread still open", [old, thread("T3", "acme-reviewer")], null],
    ["GitHub gave no time: as before", [old, replied("T4", undefined)], "replied"],
  ];
  for (const [name, threads, how] of cases) {
    const s: Snapshot = { ...read(node({ mine: true, reviews: [second], threads })), conflict: false, failedChecks: [], mergeStateStatus: "BLOCKED" };
    assert.equal(changeRequestAnswer(s), how, name);
    assert.equal(waitsOnReviewer(s), how && "acme-reviewer", name);
    assert.equal(prPresentation(pr({ snapshot: s })).label, how ? "Waiting on acme-reviewer" : threadsToFix(s).length ? "2 review threads" : "Changes requested", name);
    const w = workspace({ enable_auto_sends: true, prs: [pr({ snapshot: s })] });
    assert.deepEqual(tasksFor(w).map(t => t.kind), how ? [] : ["review"], name);
    const f = await engineFixture(t, w); await f.settle();
    assert.equal(f.sends.length, how ? 0 : 1, name);
    assert.deepEqual(violations(await f.get(), f.now()), [], name);
  }
});

test("a reply on another reviewer's thread doesn't answer this reviewer's change request", () => {
  const s = snapshot({ mine: true, reviewDecision: "CHANGES_REQUESTED", changesRequested: { at: REVIEW_AT, commit: "first-head", by: "acme-reviewer" },
    threads: [{ id: "T1", updatedAt: REVIEW_AT, by: "acme-lead", answered: true }, { id: "T2", updatedAt: REVIEW_AT, by: "acme-reviewer" }] });
  assert.equal(changeRequestAnswer(s), null);
  assert.deepEqual(threadsToFix(s).map(x => x.id), ["T2"]);
});

test("an older snapshot (no owner, no thread authors) keeps the old behaviour: unknown is the developer's", () => {
  const s = snapshot({ reviewDecision: "CHANGES_REQUESTED", threads: [{ id: "T1", updatedAt: REVIEW_AT }] });
  assert.equal(developersPr(s), true);
  assert.equal(reviewAsks(s), true);
});

test("thread authors never change a review task's fingerprint: an upgrade doesn't make old reviews new work", () => {
  const plain = snapshot({ threads: [{ id: "T1", updatedAt: REVIEW_AT }] });
  const authored = snapshot({ mine: true, threads: [{ id: "T1", updatedAt: REVIEW_AT, by: "acme-reviewer" }] });
  assert.deepEqual(tasksFor(workspace({ prs: [pr({ snapshot: authored })] })), tasksFor(workspace({ prs: [pr({ snapshot: plain })] })));
});

test("GitLab: the signed-in user decides ownership and thread authorship", () => {
  const discussions = [
    { id: "d1", notes: [{ resolvable: true, resolved: false, author: { username: "acme-reviewer" }, created_at: REVIEW_AT }, { resolvable: true, resolved: false, author: { username: "acme-dev" }, created_at: "2026-01-01T10:00:00Z" }] },
    { id: "d2", notes: [{ resolvable: true, resolved: false, author: { username: "acme-dev" }, created_at: REVIEW_AT }] },
  ];
  assert.deepEqual(threadsOf(discussions, "T", "acme-dev"), [
    { id: "d1", updatedAt: "2026-01-01T10:00:00Z", by: "acme-reviewer", answered: true },
    { id: "d2", updatedAt: REVIEW_AT, by: "acme-dev", own: true, answered: true },
  ]);
  const mr = { iid: 1, title: "x", web_url: "https://gitlab.com/example/app/-/merge_requests/1", state: "opened", sha: "h", target_branch: "main", source_branch: "f", author: { username: "acme-teammate" }, detailed_merge_status: "mergeable" };
  const parts = { trunk: "main", approvals: null, threads: [], jobs: [], whole: true, observedAt: "T" };
  assert.equal(parseMr(mr, { ...parts, me: "acme-dev" }).mine, false);
  assert.equal(parseMr({ ...mr, author: { username: "ACME-dev" } }, { ...parts, me: "acme-dev" }).mine, true);
  assert.equal(parseMr(mr, parts).mine, undefined, "glab didn't say who is signed in: unknown");
  // A GitLab change request on the developer's MR whose every thread they answered waits on the reviewer.
  const s = parseMr({ ...mr, author: { username: "acme-dev" }, detailed_merge_status: "requested_changes" }, { ...parts, me: "acme-dev", threads: threadsOf(discussions.slice(0, 1), "T", "acme-dev") });
  assert.equal(changeRequestAnswer(s), "replied");
  assert.equal(reviewAsks(s), false);
});

test("the Pull requests page: an answered change request waits, an unanswered one is to fix", () => {
  const base: InboxPr = { repo: "example/app", number: 1, title: "x", url: "u", author: { login: "acme-dev", name: "acme-dev" }, state: "OPEN", draft: false,
    baseRef: "main", headRef: "f", headSha: "h", pushedAt: 1, updatedAt: 1, additions: 0, deletions: 0, files: 0,
    threads: { resolved: 0, total: 0, fromOthers: false }, reviewers: [{ login: "acme-reviewer", state: "changes" }], requested: null, yourReview: null,
    decision: "changes", checks: { state: "passed", passed: 1, failed: 0, running: 0, failedNames: [] }, mergeable: "blocked", canMerge: true, autoMerge: false, inQueue: false, labels: [] } as InboxPr;
  assert.equal(sectionOf(base, ["acme-dev"], 2), "returned");
  assert.equal(sectionOf({ ...base, answered: "replied" }, ["acme-dev"], 2), "waiting");
});
