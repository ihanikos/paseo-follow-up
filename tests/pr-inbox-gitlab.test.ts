import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tempDir, trackPersistence, fileTempDir } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { glabApi, listMine, mineQueries, parseMrRow } from "../server/gitlab";
import { FORGE_ACTIONS, LISTED_FORGES, buildInbox, forgeActs, pageNoun, paneFacts, refuseWhy, refusedLine, rowLabel, statusGlyphs, type InboxPr } from "../shared/pr-inbox";
import { prRef, prUrl } from "../shared/forge";
/** PrInbox saves under its data dir; never the working directory (invariant 498). */
const DIR = fileTempDir("pr-inbox-gitlab-");

// gitlab-mrs-on-the-pr-page (invariant 347): the Pull requests page lists the GitLab merge requests the developer is on,
// read through glab (a fake: FOLLOW_UP_GLAB_BIN), beside GitHub's PRs. Invented data only; no GitLab is reached.
const ROOT = join(import.meta.dirname, "..");
const FAKE = join(ROOT, "tests/fixtures/fake-glab.mjs");
const NOW = Date.parse("2026-03-10T12:00:00Z");
const HOST = "gitlab.acme.dev";
const REPO = `${HOST}/platform/web/app`;
const ME = "kai.d";
const mrUrl = (n: number) => `https://${HOST}/platform/web/app/-/merge_requests/${n}`;
const mrNode = (iid: number, o: Record<string, unknown> = {}) => ({
  iid, title: `Change ${iid}`, web_url: mrUrl(iid), state: "opened", draft: false, sha: `sha-${iid}`,
  source_branch: `topic-${iid}`, target_branch: "main", author: { username: "dana-l", name: "Dana Lee" },
  updated_at: "2026-03-10T09:00:00Z", merged_at: null, reviewers: [], assignees: [], labels: ["billing"],
  detailed_merge_status: "not_approved", has_conflicts: false, merge_when_pipeline_succeeds: false,
  blocking_discussions_resolved: true, references: { full: `platform/web/app!${iid}` }, description: `Body of ${iid}.`,
  ...o,
});

function fixture(dir: string, extra: Record<string, unknown> = {}) {
  const q = mineQueries(ME, NOW - 24 * 3600_000);
  const at = (path: string) => `${HOST} ${path}`;
  const body = {
    [at("user")]: { username: ME, name: "Kai Doe" },
    [at(q.author)]: [mrNode(42, { author: { username: ME, name: "Kai Doe" }, detailed_merge_status: "mergeable", reviewers: [{ username: "rin-q", name: "Rin Q" }] }), mrNode(43, { author: { username: ME, name: "Kai Doe" }, draft: true, detailed_merge_status: "draft_status" })],
    [at(q.reviewer)]: [mrNode(41, { reviewers: [{ username: ME, name: "Kai Doe" }] })],
    [at(q.assignee)]: [mrNode(42, { author: { username: ME, name: "Kai Doe" }, detailed_merge_status: "mergeable", reviewers: [{ username: "rin-q", name: "Rin Q" }] })],
    [at(q.merged)]: [mrNode(40, { author: { username: ME, name: "Kai Doe" }, state: "merged", merged_at: "2026-03-10T10:00:00Z" })],
    [at(q.approved)]: [],
    [at("projects/platform%2Fweb%2Fapp")]: { id: 7, path_with_namespace: "platform/web/app", permissions: { project_access: { access_level: 30 }, group_access: null } },
    ...extra,
  };
  const file = join(dir, "glab.json"); writeFileSync(file, JSON.stringify(body));
  return file;
}
const env = (file: string, log?: string) => ({ ...process.env, FOLLOW_UP_GLAB_BIN: FAKE, FAKE_GLAB_FIXTURE: file, ...(log ? { FAKE_GLAB_LOG: log } : {}) });

test("gitlab-mrs-on-the-pr-page: the page lists GitLab too, and GitLab's merge requests act only where GitLab can", () => {
  assert.deepEqual(LISTED_FORGES, ["github", "gitlab"]);
  assert.deepEqual([...FORGE_ACTIONS.gitlab].sort(), ["add_reviewers", "approve", "auto_merge", "auto_merge_off", "merge", "remove_reviewers", "rerun_checks", "send_fix", "unapprove"]);
  assert.equal(forgeActs(REPO, "approve"), true, "Approve goes through glab, pinned to the head (invariant 409)");
  assert.equal(forgeActs(REPO, "ready"), false);
  assert.equal(forgeActs(REPO, "merge"), true);
  assert.equal(forgeActs("example/app", "approve"), true);
});

test("a GitLab list item reads as the page's row", () => {
  const p = parseMrRow(mrNode(41, { reviewers: [{ username: ME, name: "Kai Doe" }] }), HOST, ME, new Set(), new Map([[REPO, true]]))!;
  assert.equal(p.repo, REPO); assert.equal(p.number, 41); assert.equal(p.url, mrUrl(41));
  assert.equal(prRef(`${p.repo}#${p.number}`), "!41");
  assert.equal(p.requested, "you"); assert.equal(p.decision, "required"); assert.equal(p.mergeable, "blocked");
  assert.equal(p.blockedBy, "Needs review");
  assert.deepEqual(p.checks, { state: "none", passed: 0, failed: 0, running: 0, failedNames: [] }, "GitLab's list says nothing about a pipeline: no check glyph, never a guess");
  const ready = parseMrRow(mrNode(42, { author: { username: ME, name: "Kai Doe" }, detailed_merge_status: "mergeable" }), HOST, ME, new Set(), new Map([[REPO, true]]))!;
  assert.equal(ready.mergeable, "clean"); assert.equal(ready.canMerge, true); assert.equal(ready.requested, null);
  assert.equal(parseMrRow(mrNode(44, { has_conflicts: true, detailed_merge_status: "conflict" }), HOST, ME, new Set(), new Map())!.mergeable, "conflicts");
  assert.equal(parseMrRow(mrNode(45, { detailed_merge_status: "ci_still_running" }), HOST, ME, new Set(), new Map())!.checks.state, "running");
  assert.equal(parseMrRow(mrNode(46, { detailed_merge_status: "discussions_not_resolved", blocking_discussions_resolved: false }), HOST, ME, new Set(), new Map())!.blockedBy, "Unresolved threads");
  assert.equal(parseMrRow(mrNode(47, { merge_when_pipeline_succeeds: true }), HOST, ME, new Set(), new Map())!.autoMerge, true);
  const approved = parseMrRow(mrNode(41, { reviewers: [{ username: ME, name: "Kai Doe" }] }), HOST, ME, new Set([`${REPO}#41`]), new Map())!;
  assert.equal(approved.yourReview?.state, "approved", "the developer's approval moves it out of Needs your review");
  assert.equal(parseMrRow(mrNode(48), HOST, ME, new Set(), new Map())!.canMerge, false, "unknown access is no Merge button (invariant 8)");
});

test("listMine reads the merge requests the developer is on, once each, through glab", async t => {
  const dir = await tempDir(t, "gl-inbox-");
  const log = join(dir, "glab.log"); appendFileSync(log, "");
  const got = await listMine(glabApi(env(fixture(dir), log)), HOST, NOW - 24 * 3600_000);
  assert.equal(got.login, ME);
  assert.deepEqual(got.prs.map(p => p.number).sort(), [40, 41, 42, 43], "an MR met by two queries is listed once");
  assert.equal(got.prs.find(p => p.number === 40)!.state, "MERGED");
  assert.equal(got.bodies[`${REPO}#41`], "Body of 41.", "the description rides the list: the pane reads nothing more");
  const calls = readFileSync(log, "utf8").trim().split("\n");
  assert.ok(calls.length <= 8, `a few calls a read, not one per merge request (${calls.length})`);
});

function deps(o: Partial<PrInboxDeps> = {}): PrInboxDeps {
  return {
    dir: DIR, now: () => NOW, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => { throw new Error("no GitHub read expected"); } }),
    api: checkedApi({ accounts: async () => [], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [] }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async () => ({ state: "submitted", result: "ok" }),
    ...o,
  };
}

test("a GitLab-only host gets the page, titled Merge requests, with refs that read !N", async t => {
  const dir = await tempDir(t, "gl-inbox-");
  const file = fixture(dir);
  let ghReads = 0;
  const inbox = trackPersistence(dir, new PrInbox(deps({
    dir, listable: () => false,
    api: { accounts: async () => { ghReads++; return []; } },
    gitlab: { hosts: () => [HOST], list: (host, since) => listMine(glabApi(env(file)), host, since) },
  })));
  const v = await inbox.read({ wait: true });
  assert.notEqual(v.listable, false, "GitLab alone is somewhere to list from");
  assert.equal(ghReads, 0, "GitHub isn't signed in: nothing asks it");
  assert.deepEqual(v.prs.map(p => p.number).sort(), [40, 41, 42, 43]);
  assert.ok(v.logins.includes(ME));
  const page = buildInbox({ prs: v.prs, logins: v.logins, now: NOW });
  assert.equal(page.noun.Many, "Merge requests"); assert.equal(page.noun.shorts, "MRs");
  assert.equal(page.rows.get(`${REPO}#41`)!.section, "review");
  assert.equal(page.rows.get(`${REPO}#42`)!.section, "ready");
  // Absent, not broken: no Ready for review on a GitLab row; Merge works as on GitHub, and Approve too (invariant 409).
  assert.equal(page.rows.get(`${REPO}#41`)!.primary?.action, "approve", "a review request reads Approve on GitLab too");
  assert.equal(page.rows.get(`${REPO}#43`)!.primary, null);
  assert.equal(page.rows.get(`${REPO}#42`)!.primary?.action, "merge");
  assert.equal(refuseWhy("approve", page.rows.get(`${REPO}#41`)!), null);
  // The refusal names what isn't built ("…can't mark it ready yet"); a skip names the MR as !43 (on GitLab, where Follow-up can't mark it ready yet)".
  assert.equal(refuseWhy("ready", page.rows.get(`${REPO}#43`)!), "is on GitLab, where Follow-up can't mark it ready yet");
  assert.equal(refusedLine({ action: "merge", refused: [{ key: `${REPO}#43`, why: "draft" }] }), "Merge skips !43 (draft)");
  assert.equal(refuseWhy("merge", page.rows.get(`${REPO}#42`)!), null);
  assert.ok(!paneFacts(page.rows.get(`${REPO}#41`)!).some(g => g.what === "checks"), "the pane never says No checks for a pipeline it didn't read");
  // The pane's read is the list's description: no request, and no threads or files (GitHub's only, for now).
  const d = await inbox.detail(`${REPO}#41`);
  assert.equal(d.body, "Body of 41."); assert.deepEqual(d.threads, []); assert.deepEqual(d.files, []);
  await assert.rejects(inbox.patch(`${REPO}#41`, "a.ts"), /GitLab/);
});

test("mixed hosts read Pull requests, and a GitHub-only host never asks GitLab", async t => {
  const dir = await tempDir(t, "gl-inbox-");
  const file = fixture(dir);
  const gh = checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [{ number: 7, title: "One", url: "https://github.com/example/app/pull/7", state: "OPEN", isDraft: false, updatedAt: "2026-03-10T09:00:00Z", additions: 1, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: "x", headRefOid: "h7", author: { login: "kai-dev" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" }, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] } }] }, merged: { nodes: [] }, requested: { nodes: [] } } }) });
  const mixed = trackPersistence(dir, new PrInbox(deps({ dir, api: gh, gitlab: { hosts: () => [HOST], list: (host, since) => listMine(glabApi(env(file)), host, since) } })));
  const v = await mixed.read({ wait: true });
  assert.equal(v.prs.length, 5);
  const page = buildInbox({ prs: v.prs, logins: v.logins, now: NOW }).noun;
  assert.equal(page.Many, "Pull requests");
  assert.equal(page.site, "GitHub and GitLab", "the page reads both, so its Read now and Reading lines name both");
  assert.equal(pageNoun([REPO]).site, "GitLab");
  assert.equal(pageNoun(["example/app"]).site, "GitHub");
  let listed = 0;
  const githubOnly = trackPersistence(dir, new PrInbox(deps({ dir, api: gh, gitlab: { hosts: () => [], list: async () => { listed++; return { login: null, prs: [], bodies: {} }; } } })));
  await githubOnly.read({ wait: true });
  assert.equal(listed, 0, "no GitLab host: the GitLab reader is never called (nor loaded: the worker imports it on the first call)");
});

test("under GitHub's limit a read still asks GitLab, and says until when GitHub's rows stay as they were", async t => {
  const dir = await tempDir(t, "gl-inbox-");
  let at = NOW, asked = 0; let release = () => {}; let gate: Promise<void> | null = null;
  const gh = checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => { asked++; return { data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 10, limit: 5000, cost: 2, resetAt: new Date(NOW + 3_600_000).toISOString() }, open: { nodes: [] }, merged: { nodes: [] }, requested: { nodes: [] } } }; } });
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, api: gh, now: () => at, gitlab: { hosts: () => [HOST], list: async () => { await gate; return { login: ME, prs: [], bodies: {} }; } } })));
  await inbox.read({ wait: true });
  const before = asked; gate = new Promise(r => { release = r; }); at += 120_000;
  const v = await inbox.read({ fresh: true });
  assert.equal(v.reading, true); assert.equal(v.waitUntil, NOW + 3_600_000);
  release(); await inbox.read({ wait: true });
  assert.equal(asked, before, "nothing was read from GitHub");
});

test("a GitLab host that fails keeps its last rows and says GitLab", async t => {
  const dir = await tempDir(t, "gl-inbox-");
  let fail = false; let at = NOW;
  const row = (n: number): InboxPr => parseMrRow(mrNode(n), HOST, ME, new Set(), new Map())!;
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, listable: () => false, now: () => at, gitlab: { hosts: () => [HOST], list: async () => { if (fail) throw new Error("glab: HTTP 429"); return { login: ME, prs: [row(41)], bodies: {} }; } } })));
  assert.equal((await inbox.read({ wait: true })).prs.length, 1);
  fail = true; at += 120_000;
  const v = await inbox.read({ wait: true });
  assert.equal(v.prs.length, 1, "a failed read never blanks the rows it had");
  assert.match(v.error ?? "", /GitLab/);
});

test("an MR row's link is GitLab's web_url, else prUrl, as every other MR link", () => {
  assert.equal(parseMrRow(mrNode(49), HOST, ME, new Set(), new Map())!.url, mrUrl(49));
  const bare = parseMrRow(mrNode(49, { web_url: undefined }), HOST, ME, new Set(), new Map())!;
  assert.equal(bare.repo, REPO, "the repository from references.full");
  assert.equal(bare.url, prUrl(REPO, 49));
});

test("an MR row's unknown slots are blank: no dash for checks or review it didn't read, no changes", () => {
  const mr = parseMrRow(mrNode(44, { detailed_merge_status: "mergeable", reviewers: [{ username: ME, name: "Kai D" }] }), HOST, ME, new Set(), new Map())!;
  const g = statusGlyphs(mr);
  assert.deepEqual(g.map(x => [x.what, !!x.unknown]), [["checks", true], ["review", true], ["merge", false]], "checks and review unread: blank slots, merge known");
  const label = rowLabel(buildInbox({ prs: [mr], logins: [ME], now: NOW }).rows.get(`${REPO}#44`)!, NOW);
  assert.doesNotMatch(label, /Pipeline|No review needed|No checks|\+0/, "a blank slot says nothing aloud either");
  assert.ok(!paneFacts(buildInbox({ prs: [mr], logins: [ME], now: NOW }).rows.get(`${REPO}#44`)!).some(f => f.unknown), "the pane leaves unknowns out");
  // A known GitLab state keeps its glyph, and GitHub's "none" is a known state (no review needed), so it keeps its mark.
  const asked = parseMrRow(mrNode(45), HOST, ME, new Set(), new Map())!;
  assert.equal(statusGlyphs(asked)[1]!.unknown, undefined);
  const gh = { ...asked, repo: "example/app", url: "https://github.com/example/app/pull/45", decision: "none" as const };
  assert.ok(statusGlyphs(gh).every(x => !x.unknown));
});

test("a tracked GitLab MR's row takes its failed jobs from the workspace's read on the same head, so Rerun failed checks is offered (invariant 476)", async t => {
  const dir = await tempDir(t, "gl-inbox-rerun-");
  const canMerge = new Map([[REPO, true]]);
  const row = (n: number): InboxPr => parseMrRow(mrNode(n, { reviewers: [{ username: ME, name: "Kai D" }] }), HOST, ME, new Set(), canMerge)!;
  let tracked: { head: string; failed: string[] } | null = { head: "sha-41", failed: ["unit", "flaky-e2e"] };
  const asked: string[] = [];
  const inbox = trackPersistence(dir, new PrInbox(deps({ dir, listable: () => false, workspaceOf: async key => key === `${REPO}#41` ? "ws-lab" : null,
    trackedChecks: (workspace, key) => { asked.push(`${workspace} ${key}`); return tracked; },
    gitlab: { hosts: () => [HOST], list: async () => ({ login: ME, prs: [row(41), row(42)], bodies: {} }) } })));
  const view = await inbox.read({ wait: true });
  const of = (n: number) => view.prs.find(p => p.number === n)!;
  assert.deepEqual(of(41).checks, { state: "failed", passed: 0, failed: 2, running: 0, failedNames: ["unit", "flaky-e2e"] });
  assert.equal(of(42).checks.failed, 0, "an untracked MR keeps what GitLab's list says");
  assert.deepEqual(asked, [`ws-lab ${REPO}#41`], "only the tracked MR is asked, from the stored read (no GitLab call)");
  const built = buildInbox({ prs: view.prs, logins: [ME], now: NOW });
  assert.equal(refuseWhy("rerun_checks", built.rows.get(`${REPO}#41`)!), null, "Rerun failed checks is offered on it");
  assert.match(refuseWhy("rerun_checks", built.rows.get(`${REPO}#42`)!)!, /no failed checks/);
  // The workspace read another head: it says nothing about this one.
  tracked = { head: "sha-older", failed: ["unit"] };
  assert.equal((await inbox.read({ wait: true, fresh: true })).prs.find(p => p.number === 41)!.checks.failed, 0);
});
