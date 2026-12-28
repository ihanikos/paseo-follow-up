// Invariant merged-stays-merged: once Follow-up knows a PR merged, no older read shows it open again, on any surface.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testStore, rm, fileTempDir, tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import "./support/render";
import { BrowserBridge } from "../server/browser-bridge";
import { recordSnapshot, supersedes } from "../server/deployment-anchor";
import { Github, GithubWriteError } from "../server/github";
import { PrActions } from "../server/pr-actions";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { Store } from "../server/store";
import { ALREADY_MERGED, mergeClick, mergeWords, type MergeScope } from "../shared/merge-click";
import type { Pr, Snapshot } from "../shared/model";
import { olderView, outcomeWord, type PrInboxView } from "../shared/pr-inbox";
import { doneWords } from "../shared/pr-undo";
import { pr, snapshot, workspace } from "./fixtures";
import { NOW, pr as inboxPr } from "./support/inbox-pr";
import { until } from "./support/until";

const { newestPrs } = await import("../client/prs-entry");
const { keptPrsView } = await import("../client/prs-kept");

const repoMerge = { methods: ["squash" as const], preferred: "squash" as const, autoMerge: true, mergeQueue: false };
const open = (patch: Partial<Snapshot> = {}) => snapshot({ prWorkflow: "github", mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", repoMerge, ...patch });

// ── The store: every workspace that tracks the PR ────────────────────────────

test("merged-stays-merged: a read asked before the one on record, or one that says a merged PR is open, changes nothing", () => {
  const early = open({ observedAt: "2026-01-01T10:00:00.000Z" }), late = open({ observedAt: "2026-01-01T10:00:09.000Z", draft: true });
  const merged = open({ state: "MERGED", observedAt: "2026-01-01T10:00:05.000Z" });
  assert.equal(supersedes(early, null, NOW), true);
  assert.equal(supersedes(early, late, NOW), false, "older");
  assert.equal(supersedes(late, early, NOW), true, "newer");
  assert.equal(supersedes(late, merged, NOW), false, "merged is final, whenever it was read");
  assert.equal(supersedes(merged, late, NOW), true, "a merge is true even from a slower read");
  const p = pr({ snapshot: merged }); recordSnapshot(p, late, NOW);
  assert.equal(p.snapshot!.state, "MERGED");
});

const HOUR = 3_600_000, iso = (n: number) => new Date(n).toISOString();

test("merged-stays-merged: after the clock steps back two hours every new read still lands, and merged stays merged", () => {
  const p = pr({ snapshot: open({ head: "old", observedAt: iso(NOW + 2 * HOUR) }) });
  for (let m = 1; m < 120; m += 7) {
    const at = NOW + m * 60_000;
    recordSnapshot(p, open({ head: `h${m}`, observedAt: iso(at) }), at);
    assert.equal(p.snapshot!.head, `h${m}`);
  }
  const done = pr({ snapshot: open({ state: "MERGED", observedAt: iso(NOW + 2 * HOUR) }) });
  recordSnapshot(done, open({ observedAt: iso(NOW) }), NOW); assert.equal(done.snapshot!.state, "MERGED");
  recordSnapshot(done, open({ state: "MERGED", mergeCommit: "m1", observedAt: iso(NOW) }), NOW); assert.equal(done.snapshot!.mergeCommit, "m1");
});

test("merged-stays-merged: the read later ticks repeat follows the same rule under a clock that stepped back", () => {
  const at = { now: NOW + 2 * HOUR };
  const github = new Github(undefined, undefined, undefined, undefined, () => at.now) as unknown as { remember(key: string, o: { snapshot: Snapshot; error: null }): void; last: Map<string, { snapshot: Snapshot }> };
  const read = (head: string, observed: number) => { github.remember("example/app#1", { snapshot: open({ head, observedAt: iso(observed) }), error: null }); return github.last.get("example/app#1")!.snapshot.head; };
  assert.equal(read("a", at.now), "a"); assert.equal(read("late", at.now - 1000), "a", "an older read landing late");
  at.now = NOW; assert.equal(read("b", at.now), "b");
});

test("merged-stays-merged: an older merged read never replaces a newer merged one, nor drops its deployment", () => {
  const deployment = (state: "deployed" | "pending", at: number) => ({ state, environment: "production", commits: [], evidence: "serving", observedAt: iso(at) });
  const merged = (state: "deployed" | "pending", at: number) => open({ state: "MERGED", mergeCommit: "m1", observedAt: iso(at), deployment: deployment(state, at) });
  const p = pr({ snapshot: open({ observedAt: iso(NOW - 60_000) }) });
  recordSnapshot(p, merged("deployed", NOW), NOW); const anchor = p.deploymentAnchor; assert.ok(anchor);
  recordSnapshot(p, merged("pending", NOW - 30_000), NOW + 1000);
  assert.equal(p.snapshot!.deployment!.state, "deployed"); assert.deepEqual(p.deploymentAnchor, anchor);
  recordSnapshot(p, merged("pending", NOW + 2000), NOW + 2000); assert.equal(p.snapshot!.deployment!.state, "pending", "a newer read still says so");
});

async function shop(o: { refuseTop?: boolean } = {}) {
  const root = fileTempDir("follow-merged-"); const store = testStore(Store, root);
  const bottom = pr({ snapshot: open({ headBranch: "feat-a", head: "a1" }) });
  const top = pr({ key: "example/app#2", number: 2, parent: bottom.key, snapshot: open({ headBranch: "feat-b", base: "feat-a", head: "b1" }) });
  // The same PRs, tracked by a second workspace, its repository written in another case.
  const twin = { ...structuredClone(bottom), key: "Example/App#1", repo: "Example/App" };
  await store.mutate(s => { s.workspaces.push(workspace({ prs: [bottom, top] }), workspace({ id: "other", prs: [twin] })); });
  let served: Pr[] = [bottom, top];
  const actions = new PrActions(store, {
    observe: async () => new Map(served.map(p => [p.key, { snapshot: p.snapshot, error: p.error }])),
    merge: async (p: Pick<Pr, "number">) => { if (p.number === 2 && o.refuseTop) throw new GithubWriteError("GitHub refused it: a check is required", false); },
    autoMerge: async () => undefined, retarget: async () => undefined,
  } as never, { invalidate() {}, merge: async () => undefined } as never, new BrowserBridge());
  actions.settle = async () => undefined; actions.savedMethod = () => "squash";
  const states = async () => (await store.snapshot()).workspaces.map(w => w.prs.map(p => p.snapshot!.state));
  return { store, actions, bottom, top, states, serve: (prs: Pr[]) => { served = prs; }, close: async () => { await actions.close(); await rm(root, { recursive: true, force: true }); } };
}

test("merged-stays-merged: a merge from one workspace shows in every workspace that tracks the PR", async () => {
  const f = await shop(); try {
    const plan = await f.actions.prepare("workspace", f.bottom.key, "merge");
    assert.equal((await f.actions.confirm(plan.id, "target")).state, "submitted");
    assert.deepEqual(await f.states(), [["MERGED", "OPEN"], ["MERGED"]]);
  } finally { await f.close(); }
});

test("merged-stays-merged: a stack that stopped partway marks the PR that did merge", async () => {
  const f = await shop({ refuseTop: true }); try {
    const plan = await f.actions.prepare("workspace", f.top.key, "merge");
    const reply = await f.actions.confirm(plan.id, "downstack");
    assert.equal(reply.state, "failed");
    assert.deepEqual(reply.merged, [f.bottom.key]);
    assert.deepEqual(await f.states(), [["MERGED", "OPEN"], ["MERGED"]]);
  } finally { await f.close(); }
});

test("merged-stays-merged: a lagging read during the next click never reopens the merged PR", async () => {
  const f = await shop(); try {
    const plan = await f.actions.prepare("workspace", f.bottom.key, "merge");
    await f.actions.confirm(plan.id, "target");
    // GitHub's read still says open; a second click finds it merged, not mergeable again.
    await assert.rejects(f.actions.prepare("workspace", f.bottom.key, "merge"), { message: ALREADY_MERGED });
    assert.deepEqual(await f.states(), [["MERGED", "OPEN"], ["MERGED"]]);
  } finally { await f.close(); }
});

test("merged-stays-merged: Merge from the page on a PR that already merged is done, not failed, and every workspace learns it", async () => {
  const f = await shop(); try {
    f.serve([{ ...f.bottom, snapshot: { ...f.bottom.snapshot!, state: "MERGED", head: "a2" } }]);
    const out = await f.actions.inboxAct("merge", [f.bottom], { [f.bottom.key]: "a1" });
    assert.equal(out.state, "submitted"); assert.equal(out.merge, "merged"); assert.match(out.result, /already merged/);
    assert.deepEqual(await f.states(), [["MERGED", "OPEN"], ["MERGED"]]);
  } finally { await f.close(); }
});

test("merged-stays-merged: a PR that merged between the check and the confirm is done, not a changed stack", async () => {
  const f = await shop(); try {
    const plan = await f.actions.prepare("workspace", f.bottom.key, "merge");
    f.serve([{ ...f.bottom, snapshot: { ...f.bottom.snapshot!, state: "MERGED" } }, f.top]);
    const out = await f.actions.confirm(plan.id, "target");
    assert.deepEqual([out.state, out.merge, out.result], ["submitted", "merged", "#1 was already merged."]);
    assert.deepEqual(await f.states(), [["MERGED", "OPEN"], ["MERGED"]]);
    const scope = { prs: [{ key: f.bottom.key, number: 1, head: "a1" }], queue: false, label: "Merge #1", a11y: "Merge #1", detail: null } satisfies MergeScope;
    const click = await mergeClick({ prepare: async () => ({ ...plan, blockers: [] }), confirm: async () => out }, f.bottom.key, scope);
    assert.equal(mergeWords(scope, click).toast!.text, "#1 was already merged.");
  } finally { await f.close(); }
});

test("merged-stays-merged: a workspace whose first read is still out learns the merge, and that read can't reopen it", async () => {
  const f = await shop(); try {
    await f.store.mutate(s => { s.workspaces[1]!.prs[0]!.snapshot = null; });
    const plan = await f.actions.prepare("workspace", f.bottom.key, "merge");
    await f.actions.confirm(plan.id, "target");
    await f.store.mutate(s => recordSnapshot(s.workspaces[1]!.prs[0]!, f.bottom.snapshot!, Date.now()));
    assert.deepEqual(await f.states(), [["MERGED", "OPEN"], ["MERGED"]]);
  } finally { await f.close(); }
});

test("merged-stays-merged: the Merge button says an already merged PR merged", async () => {
  const scope = { prs: [{ key: "example/app#1", number: 1, head: "a1" }], queue: false, label: "Merge #1", a11y: "Merge #1", detail: null } satisfies MergeScope;
  const out = await mergeClick({ prepare: async () => { throw new Error(ALREADY_MERGED); }, confirm: async () => { throw new Error("never"); } } as never, "example/app#1", scope);
  assert.equal(out.state, "submitted");
  const words = mergeWords(scope, out);
  assert.equal(words.button, "Merged"); assert.match(words.toast!.text, /#1 was already merged\./); assert.equal(words.toast!.variant, "success");
});

// ── The Pull requests page: searches, the saved copy, the replies ────────────

const KEYS = ["example/app#5120", "example/app#5121"];
const node = (n: number) => ({
  number: n, title: `Cache the price list ${n}`, url: `https://github.com/example/app/pull/${n}`, state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 8, deletions: 1, changedFiles: 2, baseRefName: "main", headRefName: `feat/cache-${n}`, headRefOid: `def${n}`,
  author: { login: "kai-dev", name: "Kai Doe" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "APPROVED", mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});
/** GitHub's search never catches up: it says both PRs are open, always. */
const answer = () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [5120, 5121].map(node) }, merged: { nodes: [] }, requested: { nodes: [] } } });
function page(dir: string, patch: Partial<PrInboxDeps> = {}) {
  const at = { now: NOW }; const gate: { held: Promise<void> | null } = { held: null }; const seen = { searches: 0 };
  const inbox = trackPersistence(dir, new PrInbox({
    dir, now: () => at.now, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => { throw new Error("no GitHub read expected"); } }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => { seen.searches++; const a = answer(); if (gate.held) await gate.held; return a; } }),
    act: async (_a, chain) => ({ state: "submitted", result: "Merged #5120.", merge: "merged", merged: chain.map(p => p.key) }),
    ...patch,
  }));
  return { inbox, at, gate, seen };
}
const stateOf = (v: PrInboxView, n: number) => v.prs.find(p => p.number === n)?.state;

test("merged-stays-merged: a search asked before the merge lands after it, and later ones lag: the row stays merged, after a restart too", async t => {
  const dir = await tempDir(t, "merged-page-"); const f = page(dir);
  await f.inbox.read({ wait: true });
  let release!: () => void; f.gate.held = new Promise<void>(r => { release = r; });
  const slow = f.inbox.read({ wait: true, fresh: true });
  await until(() => f.seen.searches === 2, "the slow search to start");
  await f.inbox.batch("merge", [KEYS[0]!]);
  // Until a search asked after the click, the row keeps its place and its outcome says Merged: no Merge button.
  const merged = (v: PrInboxView) => v.outcomes[KEYS[0]!]?.action === "merge" && v.outcomes[KEYS[0]!]?.state === "submitted";
  const now = await f.inbox.read();
  assert.ok(merged(now), "at once"); assert.equal(stateOf(now, 5120), "OPEN", "in its place");
  assert.equal(stateOf(f.inbox.last()!, 5120), "MERGED", "what the worker's other readers get");
  release(); f.gate.held = null; await slow;
  assert.ok(merged(await f.inbox.read()), "after the older search"); assert.equal(stateOf(await f.inbox.read(), 5120), "OPEN", "still in its place");
  assert.equal(stateOf(f.inbox.last()!, 5120), "MERGED");
  // Past the outcome's ten minutes, with GitHub's search still behind.
  f.at.now += 11 * 60_000;
  const v = await f.inbox.read({ wait: true });
  assert.equal(stateOf(v, 5120), "MERGED"); assert.equal(stateOf(v, 5121), "OPEN");
  await f.inbox.close();
  const again = page(dir, { api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => { throw new Error("offline"); } }) });
  again.at.now = f.at.now;
  assert.equal(stateOf(await again.inbox.read({ wait: true }), 5120), "MERGED", "the saved copy");
  await again.inbox.close();
});

test("merged-stays-merged: a restart right after the merge opens on it merged, before any search", async t => {
  const dir = await tempDir(t, "merged-page-"); const f = page(dir);
  await f.inbox.read({ wait: true }); await f.inbox.batch("merge", [KEYS[0]!]); await f.inbox.close();
  const again = page(dir);
  const v = await again.inbox.read();
  assert.equal(again.seen.searches, 0); assert.equal(stateOf(v, 5120), "MERGED"); assert.equal(stateOf(v, 5121), "OPEN");
  await again.inbox.close();
});

test("merged-stays-merged: a merge made from the workspace shows on the page without a search", async t => {
  const dir = await tempDir(t, "merged-page-"); const known = new Map<string, number>();
  const f = page(dir, { mergedAt: async () => known });
  assert.equal(stateOf(await f.inbox.read({ wait: true }), 5120), "OPEN");
  known.set(KEYS[0]!, NOW);
  assert.equal(stateOf(await f.inbox.read(), 5120), "MERGED"); assert.equal(f.seen.searches, 1);
  await f.inbox.close();
});

test("merged-stays-merged: approve, ready and the rest keep their outcome until a search asked after them landed", async t => {
  const dir = await tempDir(t, "merged-page-");
  const f = page(dir, { act: async () => ({ state: "submitted", result: "" }) });
  await f.inbox.read({ wait: true });
  f.at.now += 1000;
  const done = await f.inbox.batch("draft", [KEYS[1]!]); assert.deepEqual([done.results.map(r => r.state), done.refused], [["submitted"], []]);
  let release!: () => void; f.gate.held = new Promise<void>(r => { release = r; });
  f.at.now += 11 * 60_000;
  assert.equal((await f.inbox.read()).outcomes[KEYS[1]!]?.state, "submitted", "nothing newer than the click was read yet");
  release(); f.gate.held = null; await f.inbox.read({ wait: true });
  assert.equal((await f.inbox.read()).outcomes[KEYS[1]!], undefined, "GitHub was asked again since");
  await f.inbox.close();
});

test("merged-stays-merged: a clock that steps back neither holds a merged row in place nor drops a done outcome early", async t => {
  const dir = await tempDir(t, "merged-page-"); const f = page(dir);
  await f.inbox.read({ wait: true });
  await f.inbox.batch("merge", [KEYS[0]!]); assert.equal(stateOf(await f.inbox.read(), 5120), "OPEN", "in its place");
  f.at.now -= 2 * HOUR;
  assert.equal((await f.inbox.read()).outcomes[KEYS[0]!]?.state, "submitted", "no search was asked since the click");
  const v = await f.inbox.read({ wait: true, fresh: true });
  assert.equal(stateOf(v, 5120), "MERGED", "a search asked after the click landed"); assert.equal(v.outcomes[KEYS[0]!], undefined);
  await f.inbox.close();
  // The other way round: the list was read before the step, the click came after it.
  const dir2 = await tempDir(t, "merged-page-"); const g = page(dir2, { act: async () => ({ state: "submitted", result: "" }) });
  await g.inbox.read({ wait: true }); g.at.now -= 2 * HOUR;
  let release!: () => void; g.gate.held = new Promise<void>(r => { release = r; });
  const slow = g.inbox.read({ wait: true, fresh: true }); await until(() => g.seen.searches === 2, "the slow search to start");
  await g.inbox.batch("draft", [KEYS[1]!]); g.at.now += 11 * 60_000;
  assert.equal((await g.inbox.read()).outcomes[KEYS[1]!]?.state, "submitted", "nothing newer than the click was read yet");
  release(); g.gate.held = null; await slow; await g.inbox.close();
});

test("merged-stays-merged: a search asked before the click that already found the PR merged keeps the row's place too", async t => {
  const dir = await tempDir(t, "merged-page-"); const gate: { held: Promise<void> | null } = { held: null }; let searches = 0, found = false;
  const f = page(dir, { api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => { searches++; if (gate.held) await gate.held; const a = answer(); if (found) Object.assign(a.data.open.nodes[0]!, { state: "MERGED", mergedAt: iso(NOW) }); return a; } }) });
  await f.inbox.read({ wait: true });
  let release!: () => void; gate.held = new Promise<void>(r => { release = r; });
  const slow = f.inbox.read({ wait: true, fresh: true }); await until(() => searches === 2, "the slow search to start");
  await f.inbox.batch("merge", [KEYS[0]!]); found = true; release(); gate.held = null; await slow;
  assert.equal(stateOf(await f.inbox.read(), 5120), "OPEN", "in its place");
  assert.equal(stateOf(await f.inbox.read({ wait: true, fresh: true }), 5120), "MERGED", "a search asked after the click");
  await f.inbox.close();
});

test("merged-stays-merged: a row a read kept from the last one isn't read since the click: its outcome stays until its own read lands", async t => {
  const dir = await tempDir(t, "merged-page-"); let broken = false;
  const nodes = [5120, 5121].map(n => ({ ...node(n), id: `PR_${n}` }));
  const api = checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async (_a: string | null, _q: string, v: Record<string, unknown>) => {
    if (!Array.isArray(v.ids)) return { data: { ...answer().data, open: { nodes: nodes.map(n => ({ id: n.id })) } } };
    if (broken) throw new Error("a chunk failed");
    return { data: { nodes: nodes.filter(n => (v.ids as string[]).includes(n.id)) } };
  } }, { ownNodes: true });
  const f = page(dir, { api, act: async () => ({ state: "submitted", result: "" }) });
  const first = await f.inbox.read({ wait: true }); assert.equal(first.prs.length, 2);
  await f.inbox.batch("draft", [KEYS[1]!]);
  broken = true; f.at.now += 11 * 60_000;
  const kept = await f.inbox.read({ wait: true, fresh: true });
  assert.match(kept.error ?? "", /from the last read/); assert.equal(kept.outcomes[KEYS[1]!]?.state, "submitted", "the search answered, the PR's own read didn't");
  assert.equal((await f.inbox.read({ wait: true, fresh: true })).outcomes[KEYS[1]!]?.state, "submitted", "kept twice");
  broken = false;
  assert.equal((await f.inbox.read({ wait: true, fresh: true })).outcomes[KEYS[1]!], undefined, "read since");
  await f.inbox.close();
});

test("merged-stays-merged: a GitLab host that failed keeps its rows' outcomes, while GitHub's rows were read", async t => {
  const dir = await tempDir(t, "merged-page-"); let down = false; const mr = { ...inboxPr({ number: 7 }), repo: "gitlab.com/example/app" };
  const gitlab = { hosts: async () => ["gitlab.com"], list: async () => { if (down) throw new Error("down"); return { prs: [mr], login: "kai-dev", bodies: {} }; } };
  const f = page(dir, { gitlab: gitlab as never, act: async () => ({ state: "submitted", result: "" }) });
  const labKey = "gitlab.com/example/app#7";
  assert.equal((await f.inbox.read({ wait: true })).prs.length, 3);
  const inner = f.inbox as unknown as { setOutcome(k: string, o: object): void };
  for (const k of [labKey, KEYS[1]!]) inner.setOutcome(k, { batch: "b", action: "draft", state: "submitted", result: "", at: f.at.now });
  down = true; f.at.now += 11 * 60_000;
  assert.deepEqual(Object.keys((await f.inbox.read({ wait: true, fresh: true })).outcomes), [labKey]);
  await f.inbox.close();
});

test("merged-stays-merged: while GitHub fails, a GitLab row that was read lets its outcome go", async t => {
  const dir = await tempDir(t, "merged-page-"); let down = false; const mr = { ...inboxPr({ number: 7 }), repo: "gitlab.com/example/app" };
  const gitlab = { hosts: async () => ["gitlab.com"], list: async () => ({ prs: [mr], login: "kai-dev", bodies: {} }) };
  const f = page(dir, { gitlab: gitlab as never, api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => { if (down) throw new Error("offline"); return answer(); } }) });
  assert.equal((await f.inbox.read({ wait: true })).prs.length, 3);
  const inner = f.inbox as unknown as { setOutcome(k: string, o: object): void };
  for (const k of ["gitlab.com/example/app#7", KEYS[1]!]) inner.setOutcome(k, { batch: "b", action: "draft", state: "submitted", result: "", at: f.at.now });
  down = true; f.at.now += 11 * 60_000;
  assert.deepEqual(Object.keys((await f.inbox.read({ wait: true, fresh: true })).outcomes), [KEYS[1]!]);
  await f.inbox.close();
});

test("merged-stays-merged: a reply built while a newer search landed carries that search's rows", async t => {
  const dir = await tempDir(t, "merged-page-"); let hold: Promise<void> | null = null, waiting = 0, title = "before";
  const f = page(dir, { api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => { const a = answer(); a.data.open.nodes[0]!.title = title; return a; } }),
    mergedAt: async () => { if (hold) { const h = hold; hold = null; waiting++; await h; } return new Map(); } });
  await f.inbox.read({ wait: true });
  let release!: () => void; hold = new Promise<void>(r => { release = r; });
  const slow = f.inbox.read(); await until(() => waiting === 1, "the slow reply to wait");
  title = "after"; const fast = structuredClone(await f.inbox.read({ wait: true, fresh: true }));
  release(); const late = structuredClone(await slow);
  const row = (v: unknown) => (v as PrInboxView).prs.find(p => p.number === 5120)!.title;
  assert.equal(row(fast), "after"); assert.equal(row(newestPrs(fast, late)), "after"); assert.equal(row(newestPrs(late, fast)), "after");
  await f.inbox.close();
});

test("merged-stays-merged: the pane says merged throughout when the workspace lets the PR go mid-read", async t => {
  const dir = await tempDir(t, "merged-page-"); let reads = 0;
  const f = page(dir, { mergedAt: async () => new Map(reads++ ? [] : [[KEYS[0]!, NOW]]) });
  const row = { ...inboxPr({ number: 5120 }), repo: "example/app" };
  Object.assign(f.inbox, { detailNow: async (key: string) => ({ key, state: "OPEN", pr: row, linked: [], threads: [] }) });
  const d = await f.inbox.detail(KEYS[0]!);
  assert.deepEqual([d.state, d.pr?.state], ["MERGED", "MERGED"]);
  await f.inbox.close();
});

test("merged-stays-merged: a workspace's merge stays on the page after that workspace stops tracking the PR", async t => {
  const dir = await tempDir(t, "merged-page-"); const known = new Map([[KEYS[0]!, NOW]]);
  const f = page(dir, { mergedAt: async () => known });
  assert.equal(stateOf(await f.inbox.read({ wait: true }), 5120), "MERGED");
  known.clear();
  assert.equal(stateOf(await f.inbox.read(), 5120), "MERGED"); assert.equal(stateOf(await f.inbox.read({ wait: true, fresh: true }), 5120), "MERGED");
  await f.inbox.close();
});

test("merged-stays-merged: a merge the pane read found is saved: a restart opens on it merged", async t => {
  const dir = await tempDir(t, "merged-page-"); const f = page(dir);
  await f.inbox.read({ wait: true });
  Object.assign(f.inbox, { detailNow: async (key: string) => ({ key, state: "MERGED", linked: [], threads: [] }) });
  await f.inbox.detail(KEYS[0]!); await f.inbox.close();
  const again = page(dir);
  assert.equal(stateOf(await again.inbox.read(), 5120), "MERGED"); assert.equal(again.seen.searches, 0);
  await again.inbox.close();
});

test("merged-stays-merged: the page never draws an older reply over a newer one, and an unchanged poll redraws nothing", async t => {
  const dir = await tempDir(t, "merged-page-"); const f = page(dir);
  const before = structuredClone(await f.inbox.read({ wait: true }));
  await f.inbox.batch("merge", [KEYS[0]!]);
  const after = structuredClone(await f.inbox.read());
  assert.equal(olderView(before, after), true); assert.equal(olderView(after, before), false);
  assert.equal(newestPrs(after, before), after, "a late reply is dropped");
  const poll = structuredClone(await f.inbox.read());
  assert.equal(newestPrs(after, poll), after, "same object for the same list");
  const edit = { ...after, outcomes: {} };
  assert.deepEqual((newestPrs(after, edit) as PrInboxView).outcomes, {}, "the page's own edit still applies");
  assert.equal(olderView({ turn: { reborn: 1 } }, after), false, "a new worker starts its own order");
  assert.equal(keptPrsView(after).turn, undefined);
  await f.inbox.close();
});

test("merged-stays-merged: the click's result is said in the server's words", () => {
  const at = (key: string, state: "submitted" | "failed", result: string) => ({ key, state, result });
  assert.equal(doneWords([at(KEYS[0]!, "submitted", "Merged #5120 and #5121."), at(KEYS[1]!, "submitted", "Merged #5120 and #5121.")]), "Merged #5120 and #5121.");
  assert.equal(doneWords([at(KEYS[0]!, "failed", "GitHub refused it")]), null);
  assert.equal(outcomeWord({ action: "merge", phase: "done", requested: true }).text, "Merge requested");
});

test("a batch that was checked for some pull requests runs for no other", async t => {
  const f = page(await tempDir(t, "merged-only-"));
  await f.inbox.read({ wait: true });
  await assert.rejects(f.inbox.batch("merge", [KEYS[0]!], undefined, { only: [KEYS[1]!] }), /The stack changed since this was checked, so nothing ran/);
  assert.equal(stateOf(await f.inbox.read(), 5120), "OPEN");
  assert.equal((await f.inbox.batch("merge", [KEYS[0]!], undefined, { only: [KEYS[0]!] })).results[0]!.state, "submitted");
});
