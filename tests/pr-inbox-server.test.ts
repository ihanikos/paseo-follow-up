import { checkedApi } from "./support/checked-graphql";
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence, fileTempDir } from "./support/store-temp-dir";
import { PrInbox, parsePrNode, searchQuery, signedImages, type PrInboxDeps } from "../server/pr-inbox";
import { PrActions } from "../server/pr-actions";
import type { Pr, Snapshot } from "../shared/model";
import { variableErrorReply, variableErrors } from "../scripts/graphql-vars.mjs";
/** PrInbox saves under its data dir; never the working directory (invariant 498). */
const DIR = fileTempDir("pr-inbox-server-");

// Invented data only.
const NOW = Date.parse("2026-03-10T12:00:00Z");
const node = (o: Record<string, unknown> = {}) => ({
  number: 2140, title: "Retry failed webhook deliveries", url: "https://github.com/example/app/pull/2140", state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 84, deletions: 12, changedFiles: 7, baseRefName: "main", headRefName: "feat/retry", headRefOid: "abc1234",
  author: { login: "dana-l", name: "Dana Lee" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [{ commit: { committedDate: "2026-03-10T08:00:00Z", statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "SUCCESS" }, { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" }] } } } }] },
  reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "kai-dev", name: "Kai Doe" } }] },
  latestReviews: { nodes: [] }, reviewThreads: { totalCount: 2, nodes: [{ isResolved: true, comments: { nodes: [{ author: { login: "kai-dev" } }] } }, { isResolved: false, comments: { nodes: [{ author: { login: "rin-q" } }] } }] },
  labels: { nodes: [{ name: "billing" }] },
  ...o,
});

test("a search node reads as the page's PR", () => {
  const p = parsePrNode(node(), ["kai-dev"], new Set())!;
  assert.equal(p.requested, "you");
  assert.deepEqual(p.checks, { state: "failed", passed: 1, failed: 1, running: 0, failedNames: ["lint"] });
  assert.deepEqual(p.threads, { resolved: 1, total: 2, fromOthers: true });
  assert.equal(p.decision, "required");
  assert.equal(p.blockedBy, "Needs review");
  assert.equal(p.canMerge, true);
  assert.equal(p.pushedAt, Date.parse("2026-03-10T08:00:00Z"));
  const team = parsePrNode(node({ reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Team", combinedSlug: "example/web" } }] } }), ["kai-dev"], new Set(["example/app#2140"]))!;
  assert.equal(team.requested, "@example/web", "a team request names the team");
  assert.equal(parsePrNode(node({ repository: { nameWithOwner: "example/app", viewerPermission: "READ" } }), ["kai-dev"], new Set())!.canMerge, false);
});

test("custom sections are aliases of the one request", () => {
  const q = searchQuery([{ id: "billing", filter: "label:billing" }, { id: "rel", filter: "base:release" }]);
  assert.match(q, /c0: search/); assert.match(q, /c1: search/);
  assert.equal(q.match(/query\(/g)!.length, 1, "one request");
});

function deps(o: Partial<PrInboxDeps> & { searches?: number[] } = {}): PrInboxDeps & { acts: unknown[][] } {
  const acts: unknown[][] = [];
  return {
    dir: DIR, now: () => NOW, on: () => true, workspaceOf: async key => key === "example/app#2141" ? "ws-1" : null,
    // Checked as GitHub checks it (scripts/graphql-vars.mjs): RepoApi.graphql's values arrive as strings.
    repoApi: { graphql: async (_repo, query, variables) => {
      const wrong = variableErrors(query, variables); if (wrong.length) return variableErrorReply(wrong);
      return { data: { repository: { pullRequest: { body: "Backs off **exponentially**.", bodyHTML: "<p>Backs off <strong>exponentially</strong>.</p>", headRefOid: "abc1234" } } } };
    } },
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => { o.searches?.push(1); return { data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [node(), node({ number: 2141, author: { login: "kai-dev", name: "Kai Doe" }, reviewDecision: "APPROVED", mergeStateStatus: "CLEAN", reviewRequests: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, commits: { nodes: [] } })] }, merged: { nodes: [] }, requested: { nodes: [] } } }; } }),
    act: async (...args) => { acts.push(args); return { state: "submitted", result: "ok" }; },
    acts, ...o,
  };
}

// Invariant 398 supersedes 328's "nothing before the page opens": with the feature on the badge (and the worker's warm
// read) reads; off, nothing at all.
test("the-pr-page-opens-on-its-last-list: the badge reads while the feature is on, the page never waits, and off reads nothing", async t => {
  const dir = await tempDir(t, "pr-inbox-");
  const searches: number[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, searches })));
  assert.equal(inbox.last(), null);
  assert.equal((await inbox.badge()).prs.length, 0, "the badge never waits on GitHub");
  assert.ok((await inbox.read({ wait: true })).prs.length, "pr_inbox waits for the search");
  assert.equal(searches.length, 1, "the badge started the search, page opened or not, and the read joined it");
  await inbox.read(); await inbox.badge();
  assert.equal(searches.length, 1, "a read under a minute old is reused");
  const off = trackPersistence(dir, new PrInbox(deps({ dir, searches: [], on: () => false })));
  const seen: number[] = [];
  const offInbox = trackPersistence(dir, new PrInbox(deps({ dir, searches: seen, on: () => false })));
  await offInbox.read(); await offInbox.badge(); await off.read();
  assert.equal(seen.length, 0, "off reads nothing");
  await inbox.close();
});

test("a host with nothing the page lists reads nothing and says so, so the page isn't offered", async t => {
  const dir = await tempDir(t, "pr-inbox-");
  const searches: number[] = [];
  const none = trackPersistence(dir, new PrInbox(deps({ dir, searches, listable: () => false })));
  const view = await none.read({ wait: true });
  assert.equal(view.listable, false);
  assert.equal((await none.badge()).listable, false);
  assert.equal(searches.length, 0, "nothing to list: no search");
  const some = trackPersistence(dir, new PrInbox(deps({ dir, searches, listable: () => true })));
  assert.notEqual((await some.read({ wait: true })).listable, false);
  assert.equal(searches.length, 1);
  await none.close(); await some.close();
});

test("a tracked PR's action goes through its workspace, any other through the page's inventory, approve pinned to the row's head", async t => {
  const dir = await tempDir(t, "pr-inbox-");
  const d = deps({ dir });
  const inbox = trackPersistence(dir, new PrInbox(d));
  const merged = await inbox.batch("merge", ["example/app#2141"]);
  assert.equal(merged.results[0]!.state, "submitted");
  assert.equal(d.acts[0]![3], "ws-1", "the tracked PR merges through its workspace");
  const approved = await inbox.batch("approve", ["example/app#2140", "example/app#2141"]);
  assert.deepEqual(approved.refused, [{ key: "example/app#2141", why: "your own PR" }]);
  assert.deepEqual(d.acts[1]!.slice(2), [{ "example/app#2140": "abc1234" }, null], "approve carries the head the row showed, and no workspace");
  assert.equal((await inbox.read()).outcomes["example/app#2140"]?.state, "submitted", "the outcome stays on the row");
  await inbox.close();
});

test("seen marks and sections are per host and survive a restart", async t => {
  const dir = await tempDir(t, "pr-inbox-");
  const a = trackPersistence(dir, new PrInbox(deps({ dir })));
  await a.markSeen("example/app#2140", 5);
  await a.setSections({ custom: [{ id: "billing", name: "Billing", filter: "label:billing" }], prefs: { review: { sort: "waiting" } } });
  await a.close();
  const b = trackPersistence(dir, new PrInbox(deps({ dir })));
  const v = await b.read();
  assert.equal(v.seen["example/app#2140"], 5);
  assert.equal(v.sections.custom[0]!.name, "Billing");
  assert.equal(v.sections.prefs.review?.sort, "waiting");
  await b.close();
});

test("a description's images pair with GitHub's signed links and its camo proxy, and only GitHub's hosts load unasked", async t => {
  const body = "Before ![shot](https://github.com/user-attachments/assets/1111) and <img src=\"https://example.com/x.png\">";
  const html = '<p><img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=x&amp;y=1"> <img src="https://camo.githubusercontent.com/zz"></p>';
  assert.deepEqual(signedImages(body, html), { "https://github.com/user-attachments/assets/1111": "https://private-user-images.githubusercontent.com/1/a.png?jwt=x&y=1", "https://example.com/x.png": "https://camo.githubusercontent.com/zz" });
  assert.deepEqual(signedImages(body, '<img src="https://private-user-images.githubusercontent.com/1/a.png">'), {}, "counts differ: nothing is guessed");
  const dir = await tempDir(t, "pr-inbox-");
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);
  const fetched: string[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, fetchImage: (async (url: string) => { fetched.push(url); return new Response(url.includes("text") ? "hello" : png); }) as typeof fetch })));
  await assert.rejects(inbox.image("https://example.com/x.png"), /signed/);
  await assert.rejects(inbox.image("http://private-user-images.githubusercontent.com/a.png"), /signed/);
  await assert.rejects(inbox.image("https://private-user-images.githubusercontent.com/text"), /isn't an image/);
  assert.match((await inbox.image("https://private-user-images.githubusercontent.com/a.png")).dataUrl, /^data:image\/png;base64,/);
  assert.equal(fetched.length, 2, "other hosts are never fetched");
  await inbox.close();
});

const snap = (o: Partial<Snapshot> = {}): Snapshot => ({
  complete: true, state: "OPEN", draft: false, head: "abc1234", base: "main", trunk: "main", headBranch: "feat/retry", title: "t",
  checks: "passing", mergeable: true, reviews: "approved", ...o,
} as unknown as Snapshot);

test("pr-actions-without-a-workspace: inboxAct reads fresh, refuses a push since the row, and approves at the pinned head", async () => {
  const approvals: string[] = [];
  let head = "abc1234";
  const github = { observe: async (prs: Pr[]) => new Map(prs.map(p => [p.key, { snapshot: snap({ head }), error: null }])), approve: async (_p: unknown, h: string) => { approvals.push(h); } };
  const actions = new PrActions(null as never, github as never, { merge: async () => undefined, invalidate: () => undefined } as never, { close() {} } as never);
  const pr: Pr = { key: "example/app#2140", repo: "example/app", number: 2140, stack: "s", parent: null, disposition: null, snapshot: null, error: null };
  const ok = await actions.inboxAct("approve", [pr], { [pr.key]: "abc1234" });
  assert.equal(ok.state, "submitted");
  assert.deepEqual(approvals, ["abc1234"]);
  head = "def5678";
  await assert.rejects(actions.inboxAct("approve", [pr], { [pr.key]: "abc1234" }), /New commits on #2140/);
  assert.deepEqual(approvals, ["abc1234"], "nothing approved after a push");
});

test("the pane's description loads through a GitHub that checks variable types (its number is in the query, never an Int! sent as a string)", async t => {
  const dir = await tempDir(t, "pr-inbox-");
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir })));
  assert.equal((await inbox.detail("example/app#631")).body, "Backs off **exponentially**.");
  await inbox.close();
});

test("prs-row-menu: Pick reviewers… asks the picked logins (saved names kept), and reviewers go only with add_reviewers", async t => {
  const asked: string[][] = [];
  const github = { observe: async (prs: Pr[]) => new Map(prs.map(p => [p.key, { snapshot: snap(), error: null }])), requestReviewers: async (_p: unknown, logins: string[]) => { asked.push(logins); } };
  const saved = [{ login: "rin-q", name: "Rin Quill" }, { login: "sol-v", name: "Sol Vance" }];
  const actions = new PrActions(null as never, github as never, { merge: async () => undefined, invalidate: () => undefined } as never, { close() {} } as never, Date.now, () => saved);
  const pr: Pr = { key: "example/app#2142", repo: "example/app", number: 2142, stack: "s", parent: null, disposition: null, snapshot: null, error: null };
  assert.match((await actions.inboxAct("add_reviewers", [pr], {}, ["rin-q", "@example/web"])).result, /Rin Quill/);
  assert.deepEqual(asked, [["rin-q", "@example/web"]], "the pick, never the saved list");
  await actions.inboxAct("add_reviewers", [pr], {});
  assert.deepEqual(asked[1], ["rin-q", "sol-v"], "the row's Add reviewers still asks the saved list");
  const dir = await tempDir(t, "pr-inbox-");
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir })));
  await assert.rejects(inbox.batch("merge", ["example/app#2141"], ["rin-q"]), /only with add_reviewers/);
  await inbox.close();
});

test("add-reviewers-is-one-click-everywhere: the worker's batch asks each PR its preset, and the read carries whom", async t => {
  const dir = await tempDir(t, "pr-inbox-");
  const mine = { author: { login: "kai-dev", name: "Kai Doe" }, reviewThreads: { totalCount: 0, nodes: [] }, latestReviews: { nodes: [] } };
  const open = [
    node({ ...mine, number: 2150, url: "https://github.com/example/app/pull/2150", reviewRequests: { nodes: [] }, updatedAt: "2026-03-10T07:00:00Z" }),
    node({ ...mine, number: 2151, url: "https://github.com/example/app/pull/2151", reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "sol-v", name: "Sol Vance" } }] }, updatedAt: "2026-03-10T10:00:00Z" }),
    node({ ...mine, number: 9, url: "https://github.com/example/site/pull/9", repository: { nameWithOwner: "example/site", viewerPermission: "WRITE" }, reviewRequests: { nodes: [] } }),
  ];
  const d = deps({ dir, api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: open }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    lastAsked: () => ({ "example/site": { logins: ["ada-l"], at: NOW - 86_400_000, key: "example/site#4" } }) });
  const inbox = trackPersistence(dir, new PrInbox(d));
  const v = await inbox.read({ wait: true });
  assert.deepEqual(v.lastAsked?.["example/site"]?.logins, ["ada-l"], "the read carries Follow-up's record");
  assert.ok(v.reviewers, "and the saved lists the worker asks from");
  const plan = await inbox.plan("add_reviewers", ["example/app#2150", "example/site#9"]);
  assert.deepEqual(plan.runs.map(r => r.reviewers), [["sol-v"], ["ada-l"]]);
  const out = await inbox.batch("add_reviewers", ["example/app#2150", "example/site#9"]);
  assert.deepEqual(out.refused, []);
  assert.deepEqual(d.acts.map(a => a[4]), [["sol-v"], ["ada-l"]], "each PR asks its own people, never one list for all");
  assert.deepEqual((await inbox.read()).lastAsked?.["example/app"], { logins: ["sol-v"], at: NOW, key: "example/app#2150" }, "the page's own request is the newest record");
  await inbox.close();
});

test("a-github-limit-shows-the-last-read (invariant 438): the pane keeps its last read and says when GitHub resets", async t => {
  const dir = await tempDir(t, "pr-inbox-");
  let now = NOW, limited = false; const reset = NOW + 3_600_000;
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, now: () => now, repoApi: { graphql: async () => {
    if (limited) throw Object.assign(new Error("GitHub API rate limit exceeded"), { rateLimited: true, resetAt: reset });
    return { data: { repository: { pullRequest: { body: "Keeps the queue warm.", bodyHTML: "<p>Keeps the queue warm.</p>", headRefOid: "abc1234" } } } };
  } } })));
  assert.equal((await inbox.detail("example/app#631")).limitedUntil, undefined);
  limited = true; now += 60 * 60_000;
  const kept = await inbox.detail("example/app#631", { head: "def5678" });
  assert.equal(kept.body, "Keeps the queue warm.", "the last read, not an error");
  assert.equal(kept.limitedUntil, reset);
  await assert.rejects(inbox.detail("example/app#632"), /rate limit/, "with nothing read yet it is still an error");
  await inbox.close();
});

// Copy link copies Graphite's page where the repository ships through Graphite (2026-12-20): the worker marks each
// GitHub row from Shipping PRs' workflow, asked once per repository; without the dep nothing is marked.
test("copy-link: rows of a repository that ships through Graphite carry graphite, asked once per repository", async t => {
  const dir = await tempDir(t, "pr-inbox-graphite-");
  const asked: string[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, shipsViaGraphite: repo => { asked.push(repo); return repo === "example/app"; } })));
  const prs = (await inbox.read({ wait: true })).prs;
  assert.ok(prs.length >= 2);
  assert.ok(prs.every(p => p.graphite === true), "every example/app row ships through Graphite");
  assert.deepEqual(asked, ["example/app"], "one ask for the repository");
  const plain = trackPersistence(dir, new PrInbox(deps({ dir: await tempDir(t, "pr-inbox-plain-"), shipsViaGraphite: () => false })));
  assert.ok((await plain.read({ wait: true })).prs.every(p => p.graphite === undefined), "a GitHub-only repository's rows carry nothing");
  await inbox.close(); await plain.close();
});

test("prs-group-by-stack: a row carries the title of the issue its branch names, once a workspace links it", async t => {
  const dir = await tempDir(t, "pr-inbox-issue-");
  const item = { key: "ACME-120", kind: "linear", url: null, title: "Orchard map on the harvest page", origin: "registered", firstSeen: "", lastSeen: "" };
  let linked: unknown = { workspaces: { "ws-9": { items: [item, { ...item, key: "ACME-7", title: null }] } } };
  const nodes = [node({ headRefName: "kai/acme-120-map" }), node({ number: 2141, headRefName: "acme-7-smoke" }), node({ number: 2142, headRefName: "tidy-up" })];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, linkedFile: async () => linked as never,
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes }, merged: { nodes: [] }, requested: { nodes: [] } } }) }) })));
  const issues = async () => (await inbox.read({ fresh: true, wait: true })).prs.map(p => p.issue);
  assert.deepEqual(await issues(), [{ key: "ACME-120", title: "Orchard map on the harvest page" }, undefined, undefined]);
  linked = { workspaces: {} };
  assert.deepEqual(await issues(), [undefined, undefined, undefined], "unlinked: the title goes with it");
  nodes.splice(1, 2, node({ number: 2143, title: "Smoke test", headRefName: "kai/acme-120-smoke", baseRefName: "kai/acme-120-map" }));
  linked = { workspaces: { "ws-9": { items: [item] } } };
  assert.deepEqual((await inbox.read({ fresh: true, wait: true })).prs.map(p => p.stackLabel), Array(2).fill("ACME-120: Orchard map on the harvest page"), "the reply names the stack");
});
