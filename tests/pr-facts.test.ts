import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { tempDir, trackPersistence, fileTempDir } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox, detailQuery, factsOf, OPEN_MS, type PrInboxDeps } from "../server/pr-inbox";
import { PrActions } from "../server/pr-actions";
import { BrowserBridge } from "../server/browser-bridge";
import { Store } from "../server/store";
import { undoToast } from "../shared/pr-undo";
import { testStore } from "./support/store-temp-dir";
import { clock, pr as fixturePr, snapshot as fixtureSnapshot, workspace as fixtureWorkspace } from "./fixtures";
import type { Pr } from "../shared/model";
import {
  batchPlan, buildInbox, canAddReviewers, checksInOrder, checksUrl, checksWords, editLink, factsForAgent, foldedFacts, reviewerName, prDetailSchema, refuseWhy,
  type InboxPr, type PrDetail, type Row,
} from "../shared/pr-inbox";
import { emptyLinkedFile, prIssueLinks, PR_ISSUES_MAX, type LinkedFile, type LinkedItem } from "../shared/linked";
import { prBatchPlanRpc } from "../shared/contracts";
import { RPC_TOOLS } from "../server/agent-parity";
import { pr as basePr } from "./support/inbox-pr";
/** PrInbox saves under its data dir; never the working directory (invariant 498). */
const DIR = fileTempDir("pr-facts-");

// Invented data only: people, repositories, keys, numbers and titles are made up (invariant 376's checks).
const NOW = Date.parse("2026-03-10T12:00:00Z");
const H = 3_600_000;
const ME = ["kai-dev"];
const KEY = "example/app#2140";
const GL_REPO = "gitlab.example.com/platform/web/app";

const pr = (o: Partial<InboxPr> & { number: number }): InboxPr => basePr({ headRef: `kai/acme-77-retry-${o.number}`, ...o });
const rowOf = (p: InboxPr, logins = ME): Row => buildInbox({ prs: [p], logins, now: NOW }).rows.get(`${p.repo}#${p.number}`)!;

const item = (o: Partial<LinkedItem> & Pick<LinkedItem, "key" | "kind">): LinkedItem => ({
  url: null, title: null, status: null, statusTone: null, origin: "registered", by: null, why: null,
  firstSeen: "2026-03-01T00:00:00Z", lastSeen: "2026-03-01T00:00:00Z", checkedAt: null, ...o,
});
const linkedFile = (workspaces: Record<string, LinkedItem[]>): LinkedFile => ({
  ...emptyLinkedFile(), workspaces: Object.fromEntries(Object.entries(workspaces).map(([id, items]) => [id, { items, excluded: [], candidates: [] }])),
});

const prNode = (o: Record<string, unknown> = {}) => ({
  body: "Retries a failed delivery.", bodyHTML: "<p>Retries a failed delivery.</p>", headRefOid: "abc1234", headRefName: "kai/acme-77-webhook-retry",
  reviewThreads: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  files: { totalCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] },
  assignees: { nodes: [{ login: "kai-dev", name: "Kai Doe" }, { login: "mo-ops" }] },
  closingIssuesReferences: { nodes: [{ number: 88, title: "Webhooks drop on timeout", url: "https://github.com/example/app/issues/88", state: "OPEN", repository: { nameWithOwner: "example/app" } }] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 4, nodes: [
    { __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci.example.com/build/1" },
    { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci.example.com/lint/1" },
    { __typename: "StatusContext", context: "deploy/preview", state: "PENDING", targetUrl: "javascript:alert(1)" },
    { __typename: "CheckRun", name: "docs", status: "COMPLETED", conclusion: "SKIPPED", detailsUrl: null },
  ] } } } }] },
  ...o,
});

function deps(o: { calls: string[]; node?: Record<string, unknown>; file?: LinkedFile; workspace?: string | null; extra?: Partial<PrInboxDeps> }): PrInboxDeps {
  return {
    dir: DIR, now: () => NOW, on: () => true, workspaceOf: async () => o.workspace ?? null,
    api: { accounts: async () => ["kai-dev"] },
    act: async () => ({ state: "submitted", result: "ok" }),
    repoApi: checkedApi({ graphql: async (_repo: string, query: string) => { o.calls.push(query); return { data: { repository: { pullRequest: prNode(o.node) } } }; } }),
    ...(o.file ? { linkedFile: async () => o.file! } : {}),
    ...o.extra,
  };
}

test("pr-facts-ride-the-pane-read: assignees, closing issues and every check come in the description's one request", async t => {
  const dir = await tempDir(t, "pr-facts-");
  const calls: string[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls })));
  const d = await inbox.detail(KEY);
  assert.equal(calls.length, 1, "one request for the description and its facts");
  const q = detailQuery(2140);
  for (const field of ["assignees(first: 10)", "closingIssuesReferences(first: 3)", "statusCheckRollup { contexts(first: 100)", "headRefName"]) assert.ok(q.includes(field), `the pane's read asks ${field}`);
  assert.deepEqual(d.assignees, [{ login: "kai-dev", name: "Kai Doe" }, { login: "mo-ops" }]);
  assert.deepEqual(d.checks, [
    { name: "build", state: "passed", url: "https://ci.example.com/build/1" },
    { name: "lint", state: "failed", url: "https://ci.example.com/lint/1" },
    { name: "deploy/preview", state: "running", url: null },
    { name: "docs", state: "skipped", url: null },
  ], "only an https link opens; a skipped check reads as skipped");
  assert.equal(d.checksTotal, 4);
  assert.deepEqual(d.linked.map(i => i.key), ["example/app#88"], "the issue it closes; with no Linear item known, the branch's acme-77 is no key (fu-378)");
  assert.equal(d.linked[0]!.url, "https://github.com/example/app/issues/88");
  await inbox.detail(KEY);
  assert.equal(calls.length, 1, "the kept read answers");
  const old = prDetailSchema.parse({ key: KEY, body: "", images: {} });
  assert.deepEqual([old.assignees, old.linked, old.checks, old.checksTotal], [[], [], [], 0], "a read without facts parses");
});

test("pr-facts-ride-the-pane-read: Linked reads linked.json, never Linear, and a link made since shows on the next read", async t => {
  const dir = await tempDir(t, "pr-facts-");
  const calls: string[] = [];
  const file = linkedFile({ "ws-other": [item({ key: "ACME-12", kind: "linear", url: "https://linear.app/acme/issue/ACME-12", title: "Older work" })] });
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls, file, workspace: "ws-1" })));
  const first = await inbox.detail(KEY);
  assert.equal(first.linked.find(i => i.key === "ACME-77")!.url, "https://linear.app/acme/issue/ACME-77", "the Linear address another item gives");
  file.workspaces["ws-1"] = { items: [item({ key: "ACME-77", kind: "linear", url: "https://linear.app/acme/issue/ACME-77", title: "Retry webhooks", status: "In Progress", statusTone: "active" })], excluded: [], candidates: [] };
  const again = await inbox.detail(KEY);
  assert.equal(calls.length, 1, "Linked is read from the file on the kept read");
  assert.deepEqual(again.linked.find(i => i.key === "ACME-77"), { kind: "linear", key: "ACME-77", title: "Retry webhooks", url: "https://linear.app/acme/issue/ACME-77", status: "In Progress", tone: "active" });
});

test("prIssueLinks: closing issues first, then branch keys, then the workspace's linked issues; each key once, capped", () => {
  const file = linkedFile({
    "ws-1": [
      item({ key: "ACME-77", kind: "linear", url: "https://linear.app/acme/issue/ACME-77", title: "Retry webhooks" }),
      item({ key: "https://slack.com/archives/C1/p1", kind: "slack", url: "https://slack.com/archives/C1/p1" }),
      item({ key: "example/app#91", kind: "issue", url: "https://github.com/example/app/issues/91", title: "Flaky retries" }),
      item({ key: "ACME-80", kind: "linear", url: "https://linear.app/acme/issue/ACME-80" }),
    ],
  });
  const closing = [{ kind: "issue" as const, key: "example/app#91", title: "Flaky retries", url: "https://github.com/example/app/issues/91", status: "Open", tone: "active" as const }];
  const got = prIssueLinks({ file, workspace: "ws-1", branch: "kai/acme-77-webhook-retry", closing });
  assert.deepEqual(got.map(i => i.key), ["example/app#91", "ACME-77", "ACME-80"], "a Slack thread is not an issue; #91 once");
  assert.equal(got.length, PR_ISSUES_MAX);
  assert.deepEqual(prIssueLinks({ file: null, workspace: null, branch: "fix-typo" }), [], "nothing known, nothing shown");
  assert.deepEqual(prIssueLinks({ file: null, workspace: null, branch: "kai/acme-5-x" }), [], "no Linear item known: no team, so no key (fu-378)");
});

test("a merge request's pane: assignees from the list, its branch's issue, checks only as the list's count", async t => {
  const dir = await tempDir(t, "pr-facts-");
  const mr = pr({ number: 41, repo: GL_REPO, url: `https://gitlab.example.com/platform/web/app/-/merge_requests/41`, assignees: ["kai-dev"], headRef: "acme-9-cache" });
  const calls: string[] = [];
  // A Linear item of team ACME is known, so the branch's acme-9 is a key (fu-378: never a made-up team).
  const file = linkedFile({ "ws-other": [item({ key: "ACME-12", kind: "linear", url: "https://linear.app/acme/issue/ACME-12" })] });
  const inbox = trackPersistence(dir, new PrInbox(deps({ calls, file, extra: {
    listable: () => false,
    gitlab: { hosts: () => ["gitlab.example.com"], list: async () => ({ login: "kai-dev", prs: [mr], bodies: { [`${GL_REPO}#41`]: "Caches the lookups." } }) },
  } })));
  await inbox.read({ wait: true });
  const d = await inbox.detail(`${GL_REPO}#41`);
  assert.equal(calls.length, 0, "no GitHub read for a merge request");
  assert.deepEqual(d.assignees, [{ login: "kai-dev" }]);
  assert.deepEqual(d.linked.map(i => i.key), ["ACME-9"]);
  assert.deepEqual([d.checks, d.checksTotal], [[], 0]);
  assert.equal(checksUrl(mr), `${mr.url}/pipelines`, "View all opens the pipelines");
  assert.equal(checksUrl(pr({ number: 5 })), "https://github.com/example/app/pull/5/checks");
});

test("factsOf: a check that hasn't finished reads running, whatever GitHub calls it", () => {
  const run = (status: string, conclusion: string | null) => factsOf({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", name: "x", status, conclusion }] } } } }] } }).checks[0]!.state;
  assert.equal(run("QUEUED", null), "running");
  assert.equal(run("IN_PROGRESS", null), "running");
  assert.equal(run("COMPLETED", "TIMED_OUT"), "failed");
  assert.equal(run("COMPLETED", "NEUTRAL"), "skipped");
  assert.deepEqual(factsOf({}), { assignees: [], closing: [], checks: [], checksTotal: 0 }, "an empty read is empty, never broken");
});

test("View all lists failed checks first, then running, passed, skipped", () => {
  const order = checksInOrder([
    { name: "a", state: "passed", url: null }, { name: "b", state: "skipped", url: null },
    { name: "c", state: "failed", url: null }, { name: "d", state: "running", url: null }, { name: "e", state: "failed", url: null },
  ]).map(c => c.name);
  assert.deepEqual(order, ["c", "e", "d", "a", "b"]);
  assert.equal(checksWords({ state: "failed", passed: 5, failed: 1, running: 2, failedNames: ["lint"] }), "5 passed · 1 failed: lint · 2 running");
});

test("Edit opens the forge's editor on the developer's own open PR only", () => {
  assert.deepEqual(editLink(rowOf(pr({ number: 7 }))), { label: "Edit on GitHub", url: "https://github.com/example/app/pull/7" });
  const mr = pr({ number: 8, repo: GL_REPO, url: "https://gitlab.example.com/platform/web/app/-/merge_requests/8" });
  assert.deepEqual(editLink(rowOf(mr)), { label: "Edit on GitLab", url: `${mr.url}/edit` });
  assert.equal(editLink(rowOf(pr({ number: 9, author: { login: "rin-q", name: "Rin Quill" }, requested: "you" }))), null, "someone else's PR");
  assert.equal(editLink(rowOf(pr({ number: 10, state: "MERGED", mergedAt: NOW - H }))), null, "a merged PR");
});

test("the folded lines: Checks · Reviewers · Linked · Assignees, each left out when it says nothing (Reviewers stays for Add)", () => {
  const p = pr({ number: 11, reviewers: [{ login: "rin-q", name: "Rin Quill", state: "approved" }, { login: "@example/web", team: true, state: "waiting" }] });
  const d = { linked: [{ kind: "linear" as const, key: "ACME-77", title: "Retry webhooks", url: null, status: null, tone: null }, { kind: "issue" as const, key: "example/app#88", title: null, url: null, status: null, tone: null }] };
  assert.deepEqual(foldedFacts(p, d), [
    { id: "checks", label: "Checks", text: "3 passed" },
    { id: "reviewers", label: "Reviewers", text: "Rin approved · @example/web" },
    { id: "linked", label: "Linked", text: "ACME-77 Retry webhooks · +1" },
  ]);
  assert.equal(foldedFacts(p, { linked: [d.linked[1]!] }).at(-1)!.text, "#88", "a GitHub issue reads as its #N");
  const people = foldedFacts(p, { linked: [], assignees: [{ login: "kai-dev", name: "Kai Doe" }, { login: "mo-ops" }] });
  assert.deepEqual(people.map(f => f.id), ["checks", "reviewers", "assignees"], "Assignees is its own line, never inside Reviewers");
  assert.equal(people.at(-1)!.text, "Kai Doe, mo-ops");
  const bare = pr({ number: 12, checks: { state: "none", passed: 0, failed: 0, running: 0, failedNames: [] } });
  assert.deepEqual(foldedFacts(bare, undefined).map(f => [f.id, f.text]), [["reviewers", "Nobody asked yet"]]);
  // The developer is "You", never their own name (docs/prs.md), asked or after their review; a team is never "You".
  const asked = pr({ number: 13, reviewers: [{ login: "kai-dev", name: "Kai Doe", state: "waiting" }, { login: "rin-q", name: "Rin Quill", state: "approved" }] });
  assert.equal(foldedFacts(asked, undefined, ["kai-dev"]).find(f => f.id === "reviewers")!.text, "You · Rin approved", "the decision's own reviewers by name alone: Status says Needs your review");
  assert.equal(reviewerName({ login: "kai-dev", name: "Kai Doe" }, ["Kai-Dev"]), "You");
  assert.equal(reviewerName({ login: "kai-dev", name: "Kai Doe", team: true }, ["kai-dev"]), "Kai Doe");
});

test("Add in Reviewers asks the people picked beside those already there; a pick of nobody new is refused", () => {
  const p = pr({ number: 13, reviewers: [{ login: "rin-q", name: "Rin Quill", state: "waiting" }] });
  const r = rowOf(p);
  assert.ok(canAddReviewers(r));
  assert.equal(refuseWhy("add_reviewers", r), "has reviewers", "the row's own Add reviewers (the saved list) still waits for none");
  assert.equal(refuseWhy("add_reviewers", r, ["mo-ops"]), null);
  assert.equal(refuseWhy("add_reviewers", r, ["Rin-Q"]), "already asked");
  const inbox = buildInbox({ prs: [p], logins: ME, now: NOW });
  assert.deepEqual(batchPlan("add_reviewers", [`example/app#13`], inbox, ["mo-ops"]).runs.map(x => x.key), ["example/app#13"]);
  assert.equal(canAddReviewers(rowOf(pr({ number: 14, draft: true }))), false, "a draft asks nobody yet");
  assert.equal(canAddReviewers(rowOf(pr({ number: 15, author: { login: "rin-q", name: "Rin Quill" }, requested: "you" }))), false, "someone else's PR");
  assert.ok(prBatchPlanRpc.input.safeParse({ action: "add_reviewers", keys: ["example/app#13"], reviewers: ["mo-ops"] }).success, "the dry run takes the pick");
});

test("agent parity: pr_detail returns the facts, and pr_batch's dry run plans the picked reviewers", async () => {
  const d: PrDetail = prDetailSchema.parse({
    key: KEY, body: "x", images: {}, assignees: [{ login: "kai-dev" }], checksTotal: 120,
    checks: [{ name: "build", state: "passed", url: "https://ci.example.com/b" }, { name: "lint", state: "failed", url: null }],
    linked: [{ kind: "linear", key: "ACME-77", title: "Retry webhooks", url: "https://linear.app/acme/issue/ACME-77", status: "In Progress", tone: "active" }],
  });
  assert.deepEqual(factsForAgent(d), {
    assignees: ["kai-dev"],
    linked: [{ key: "ACME-77", kind: "linear", title: "Retry webhooks", url: "https://linear.app/acme/issue/ACME-77", status: "In Progress" }],
    checks: [{ name: "lint", state: "failed" }, { name: "build", state: "passed", url: "https://ci.example.com/b" }],
    moreChecks: 118,
  });
  const tool = RPC_TOOLS.find(t => t.name === "pr_detail")!;
  const view = (tool as { view: (out: PrDetail, a: Record<string, unknown>) => Record<string, unknown> }).view(d, { key: KEY });
  for (const k of ["assignees", "linked", "checks"]) assert.ok(k in view, `pr_detail returns ${k}`);
  const batch = RPC_TOOLS.find(t => t.name === "pr_batch") as { before: { input: (a: Record<string, unknown>) => Record<string, unknown> } };
  assert.deepEqual(batch.before.input({ action: "add_reviewers", keys: [KEY], reviewers: ["mo-ops"] }), { action: "add_reviewers", keys: [KEY], reviewers: ["mo-ops"] });
  const mcp = await readFile(new URL("../server/mcp.mjs", import.meta.url), "utf8");
  assert.match(mcp, /\["pr_detail", "Read one PR's description \(markdown\), assignees, linked issues/);
});

// ---------- review round (CodeRabbit on #675): Undo, the tracked path, teams, exclusions, check freshness ----------

const reviewersSnap = (o: Partial<{ requested: string[]; teams: string[]; reviewed: string[] }> = {}) => ({ author: "kai-dev", requested: [] as string[], teams: [] as string[], reviewed: [] as string[], complete: true, ...o });

test("Add asks only the people not already asked, so Undo takes back this click's requests and never one open before it", async () => {
  const asked: string[][] = []; const removed: string[][] = [];
  let reviewers = reviewersSnap({ requested: ["rin-q"], teams: ["web"] });
  const github = {
    observe: async (prs: Pr[]) => new Map(prs.map(p => [p.key, { snapshot: fixtureSnapshot({ head: "abc1234", reviewers: structuredClone(reviewers) }), error: null }])),
    requestReviewers: async (_p: unknown, l: string[]) => { asked.push(l); },
    removeReviewers: async (_p: unknown, l: string[]) => { removed.push(l); },
  };
  const actions = new PrActions(null as never, github as never, { merge: async () => undefined, invalidate: () => undefined } as never, { close() {} } as never, () => NOW, () => []);
  const p = fixturePr({ key: KEY, number: 2140, snapshot: null });
  const add = await actions.inboxAct("add_reviewers", [p], {}, ["rin-q", "mo-ops", "example/web"]);
  assert.deepEqual(asked, [["mo-ops"]], "rin-q and the web team were asked before this click");
  assert.deepEqual(add.asked, ["mo-ops"], "Undo's list is only the new request");
  const toast = undoToast("add_reviewers", [{ key: KEY, state: add.state, result: add.result, reviewers: add.asked }])!;
  await actions.inboxAct("remove_reviewers", [p], {}, toast.runs[0]!.reviewers);
  assert.deepEqual(removed, [["mo-ops"]], "Undo never takes back rin-q's earlier request");
  const none = await actions.inboxAct("add_reviewers", [p], {}, ["RIN-Q", "@example/web"]);
  assert.deepEqual([none.state, none.result, none.asked], ["failed", "Everyone picked is already asked.", undefined], "a pick of nobody new asks nobody");
  assert.equal(asked.length, 1);
  reviewers = reviewersSnap({ reviewed: ["rin-q"] });
  assert.deepEqual((await actions.inboxAct("add_reviewers", [p], {}, ["rin-q"])).asked, ["rin-q"], "someone who already reviewed is asked again: a new request");
});

test("a tracked PR's Add asks the picked people beside those already there; the saved list still leaves a PR with reviewers alone", async t => {
  const directory = await tempDir(t, "pr-facts-tracked-");
  const store = testStore(Store, directory);
  const tracked = fixturePr({ snapshot: fixtureSnapshot({ reviewers: reviewersSnap({ requested: ["rin-q"] }) }) });
  await store.mutate(s => { s.workspaces = [fixtureWorkspace({ prs: [tracked] })]; });
  const current = structuredClone(tracked.snapshot!);
  const writes: string[][] = [];
  const github = {
    observe: async (list: { key: string }[]) => new Map(list.map(p => [p.key, { snapshot: structuredClone(current), error: null }])),
    requestReviewers: async (_p: unknown, logins: string[]) => { writes.push(logins); current.reviewers!.requested.push(...logins); },
  };
  const actions = new PrActions(store, github as never, { merge: async () => undefined, invalidate() {} } as never, new BrowserBridge(), () => clock, () => [{ login: "sol-v", name: "Sol Vance" }]);
  t.after(() => actions.close());
  const reply = await actions.requestReviewers("workspace", tracked.key, ["rin-q", "mo-ops"]);
  assert.deepEqual(writes, [["mo-ops"]], "the pick is asked, never 'Reviewers already assigned'");
  assert.equal(reply.state, "submitted", reply.result);
  assert.deepEqual((reply as { asked?: string[] }).asked, ["mo-ops"], "Undo takes back only mo-ops");
  await assert.rejects(actions.requestReviewers("workspace", tracked.key, ["rin-q"]), /already asked/);
  assert.equal((await actions.requestReviewers("workspace", tracked.key)).result, "Reviewers already assigned.", "the saved list keeps today's rule");
  assert.equal(writes.length, 1);
});

test("Add's refusal reads a team the way GitHub lists it (@org/team) and the picker sends it (org/team)", () => {
  const p = pr({ number: 16, reviewers: [{ login: "@example/web", team: true, state: "waiting" }, { login: "rin-q", state: "approved" }] });
  const r = rowOf(p);
  assert.equal(refuseWhy("add_reviewers", r, ["example/web"]), "already asked");
  assert.equal(refuseWhy("add_reviewers", r, ["@Example/Web"]), "already asked");
  assert.equal(refuseWhy("add_reviewers", r, ["example/api"]), null, "a new team is asked");
  assert.equal(refuseWhy("add_reviewers", r, ["rin-q"]), null, "asking a reviewer again is a new request");
});

test("Linked leaves out a branch key the developer removed from the PR's workspace; other branch keys still show", () => {
  const file = linkedFile({ "ws-1": [], "ws-other": [item({ key: "ACME-12", kind: "linear", url: "https://linear.app/acme/issue/ACME-12" })] });
  file.workspaces["ws-1"]!.excluded = [{ key: "ACME-77", at: "2026-03-01T00:00:00Z", by: "developer", reason: null, item: null }];
  assert.deepEqual(prIssueLinks({ file, workspace: "ws-1", branch: "kai/acme-77-acme-78-retry" }).map(i => i.key), ["ACME-78"]);
  assert.deepEqual(prIssueLinks({ file, workspace: "ws-2", branch: "kai/acme-77-retry" }).map(i => i.key), ["ACME-77"], "another workspace's removal is its own");
});

test("a kept read holding a running check is read again after the page's cadence; a settled one waits for the PR to move", async t => {
  const dir = await tempDir(t, "pr-facts-");
  const calls: string[] = [];
  let now = NOW;
  const node: Record<string, unknown> = {};
  const inbox = trackPersistence(dir, new PrInbox({ ...deps({ calls, node }), now: () => now }));
  (inbox as unknown as { cache: { prs: InboxPr[] } }).cache = { prs: [pr({ number: 2140, headSha: "abc1234" })] };
  assert.equal((await inbox.detail(KEY)).checks.find(c => c.name === "deploy/preview")!.state, "running");
  await inbox.detail(KEY);
  assert.equal(calls.length, 1, "a repeat read reuses the kept one at once");
  now += OPEN_MS + 1;
  node.commits = { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 1, nodes: [{ __typename: "CheckRun", name: "deploy/preview", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: null }] } } } }] };
  assert.equal((await inbox.detail(KEY)).checks[0]!.state, "passed", "the check finished without moving the head or update time");
  assert.equal(calls.length, 2);
  now += 10 * OPEN_MS;
  await inbox.detail(KEY);
  assert.equal(calls.length, 2, "nothing running: kept until the PR moves");
});

test("a kept read whose only running check is past the page is read again too, with a failure beside it or not", async t => {
  for (const failed of [0, 1]) {
    const dir = await tempDir(t, "pr-facts-");
    const calls: string[] = [];
    let now = NOW;
    // Every named check has finished; GitHub's counts say one more still runs, so the pane's row says so (invariant 1215).
    const contexts = (running: number) => ({ totalCount: 101, nodes: [{ __typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: null }],
      checkRunCountsByState: [{ state: "SUCCESS", count: 100 - running }, { state: "FAILURE", count: failed }, { state: "IN_PROGRESS", count: running }], statusContextCountsByState: [] });
    const node: Record<string, unknown> = { number: 2140, title: "Retry a failed delivery", state: "OPEN", updatedAt: "2026-03-10T11:00:00Z", author: { login: "kai-dev" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" } };
    const checksAre = (running: number) => { node.commits = node.rowCommits = { nodes: [{ commit: { statusCheckRollup: { contexts: contexts(running) } } }] }; };
    checksAre(1);
    const inbox = trackPersistence(dir, new PrInbox({ ...deps({ calls, node }), now: () => now }));
    (inbox as unknown as { cache: { prs: InboxPr[] } }).cache = { prs: [pr({ number: 2140, headSha: "abc1234" })] };
    const first = await inbox.detail(KEY);
    assert.equal(first.pr!.checks.running, 1);
    assert.ok(!first.checks.some(c => c.state === "running"), "no named check runs");
    now += OPEN_MS + 1;
    checksAre(0);
    assert.equal((await inbox.detail(KEY)).pr!.checks.running, 0, `${failed} failed: the pane never keeps saying running`);
    now += 10 * OPEN_MS;
    await inbox.detail(KEY);
    assert.equal(calls.length, 2, "nothing running: kept until the PR moves");
  }
});

test("pr_detail says its checks are bounded, and where the rest are", async () => {
  const mcp = await readFile(new URL("../server/mcp.mjs", import.meta.url), "utf8");
  assert.match(mcp, /its head's checks \(up to 100; moreChecks counts the rest/);
  assert.doesNotMatch(mcp, /every check on its head/);
});
