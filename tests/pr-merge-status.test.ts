// `a-merge-status-says-what-is-known` (#5): on the Pull requests page a merge state GitHub hasn't worked out yet, a
// branch behind its base and a real blocker each say what they are, in the pane's head, the hover preview (both read
// mergeState and paneFacts), the row and its status icon. What may merge never moves with the words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkedApi } from "./support/checked-graphql";
import { fileTempDir, trackPersistence } from "./support/store-temp-dir";
import { parsePrNode, PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { parseMrRow } from "../server/gitlab";
import { buildInbox, githubHeld, linkedRow, mergeState, narrowWord, paneFacts, refuseWhy, statusGlyphs, type InboxPr } from "../shared/pr-inbox";
import { statusTip } from "../shared/pr-status-tip";
import { mergeInboxViews } from "../shared/prs-fleet";

// Invented data only.
const DIR = fileTempDir("pr-merge-status-");
const NOW = Date.parse("2026-03-10T12:00:00Z"), ME = ["kai-dev"];
const run = (name: string, status: string, conclusion: string | null) => ({ __typename: "CheckRun", name, status, conclusion });
const PASSED = [run("unit", "COMPLETED", "SUCCESS")];
/** The developer's own PR: write permission, passing checks, no review needed, no conflict, no queue, no stack. */
const node = (o: Record<string, unknown> = {}, checks = PASSED) => ({
  number: 2140, title: "Retry failed webhook deliveries", url: "https://github.com/example/app/pull/2140", state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 84, deletions: 12, changedFiles: 7, baseRefName: "main", headRefName: "feat/retry", headRefOid: "abc1234",
  author: { login: "kai-dev", name: "Kai Doe" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: null, mergeStateStatus: "CLEAN", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [{ commit: { committedDate: "2026-03-10T08:00:00Z", statusCheckRollup: { contexts: { nodes: checks } } } }] },
  reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] }, ...o,
});
const read = (o: Record<string, unknown> = {}, checks = PASSED) => parsePrNode(node(o, checks), ME, new Set())!;
/** What each surface says: the head, the pane's merge fact, the row's word and the merge icon's hover. */
function said(p: InboxPr) {
  const row = buildInbox({ prs: [p], logins: ME, now: NOW }).rows.get(`${p.repo}#${p.number}`)!;
  const merge = statusGlyphs(p, ME).find(g => g.what === "merge")!;
  assert.deepEqual(mergeState(linkedRow(p, ME, NOW), NOW), mergeState(row, NOW), "the hover preview's row says the head's words");
  return { row, head: mergeState(row, NOW), glyph: merge.words, facts: paneFacts(row).map(g => g.words), word: row.word.text, tip: statusTip(merge, p, ME) };
}

test("a merge state GitHub hasn't worked out reads Merge status unknown on every surface", () => {
  for (const mergeStateStatus of ["UNKNOWN", null, undefined, "SOMETHING_NEW"]) {
    const s = said(read({ mergeStateStatus, mergeable: "UNKNOWN" }));
    assert.deepEqual(s.head, { text: "Merge status unknown", tone: "muted" }, String(mergeStateStatus));
    assert.equal(s.glyph, "Merge status unknown"); assert.equal(s.word, "Merge status unknown"); assert.equal(s.tip, "Merge status unknown");
    assert.ok(!s.facts.includes("Merge status unknown"), "the facts leave out what the head says");
    assert.equal(s.row.section, "waiting"); assert.equal(refuseWhy("merge", s.row), "not ready", "unknown is never ready to merge");
  }
});

test("Checking merge status shows only while a read is out, and only for an unknown merge state", () => {
  const { row } = said(read({ mergeStateStatus: "UNKNOWN" }));
  assert.deepEqual(mergeState(row, NOW, true), { text: "Checking merge status", tone: "muted", checking: true }, "the head draws a spinner beside it");
  assert.equal(mergeState(row, NOW, false).text, "Merge status unknown");
  assert.equal(mergeState(said(read()).row, NOW, true).text, "Ready to merge");
  assert.equal(mergeState(said(read({ mergeStateStatus: "BEHIND" })).row, NOW, true).text, "Behind main");
});

test("a branch behind its base names the base", () => {
  const s = said(read({ mergeStateStatus: "BEHIND", baseRefName: "release/2" }));
  assert.deepEqual(s.head, { text: "Behind release/2", tone: "warning" });
  assert.equal(s.glyph, "Behind release/2"); assert.equal(s.word, "Behind release/2");
  assert.equal(refuseWhy("merge", s.row), "not ready");
  assert.equal(said(read({ mergeStateStatus: "BEHIND", baseRefName: "" })).head.text, "Behind the base branch", "no base read");
  assert.equal(said(read({ mergeStateStatus: "BEHIND" }, [run("unit", "IN_PROGRESS", null)])).head.text, "Behind main", "running checks don't hide it");
});

test("the row's word has the merge icon's tone, so a narrow row says Behind main too", () => {
  const { row } = said(read({ mergeStateStatus: "BEHIND" }));
  assert.deepEqual(row.word, { text: "Behind main", tone: "warning" });
  assert.equal(narrowWord(row, false)?.text, "Behind main");
  assert.equal(said(read({ mergeStateStatus: "UNKNOWN" })).row.word.tone, "muted");
});

test("behind its base, the row says so as the head does, unless a review it needs comes first", () => {
  const asked = { mergeStateStatus: "BEHIND", reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "dana", name: "Dana Roe" } }] } };
  // Nobody has to review it: up to date, it would be Ready to merge with the same reviewer asked.
  assert.equal(said(read({ ...asked, mergeStateStatus: "CLEAN" })).row.section, "ready");
  const optional = said(read(asked));
  assert.deepEqual([optional.head, optional.row.word], Array(2).fill({ text: "Behind main", tone: "warning" }));
  const required = said(read({ ...asked, reviewDecision: "REVIEW_REQUIRED" }));
  assert.equal(required.word, "Waiting on Dana"); assert.match(required.head.text, /review/i);
});

/** Where the row and the head say different things on purpose. First match wins; in every other case below they are the same, tone included. */
type Case = { state: string; checks: string; review: string; asked: boolean; write: boolean; section: string };
const ON_PURPOSE: { why: string; when: (c: Case) => boolean; row: RegExp; head: RegExp }[] = [
  { why: "the section's name already says it is ready", when: c => c.section === "ready", row: /^(Approved)?$/, head: /^Ready to merge$/ },
  { why: "a failed check: the row names it, the head counts, its Checks block names them", when: c => c.section === "waiting" && c.checks === "failed", row: /^Checks failed: unit$/, head: /^1 check failed$/ },
  { why: "the section says nobody is asked, so the row says whom to ask", when: c => c.section === "noreviewers", row: /^(Nobody to suggest yet|Only maintainers can add reviewers here)$/, head: /^(Review required|Waits on its maintainers|Checks running|1 check failed)$/ },
  { why: "someone else merges: the head says who acts, beside the PR's actions; the row says how far the PR is", when: c => !c.write && !(c.state === "behind" && c.review !== "required"),
    row: /^(Waits on maintainers|Approved · checks running|Checks running|Waiting on (Dana|review)|Merge status unknown|Blocked, GitHub gives no reason|Pipeline must pass)$/, head: /^Waits on its maintainers$/ },
  { why: "running checks: the row says them first (green once approved), the head a review or a pipeline known to block", when: c => c.checks === "running" && !(c.state === "behind" && c.review !== "required"),
    row: /^(Approved · )?checks running$/i, head: /^(Checks running|Pipeline running|Review required from Dana)$/ },
  { why: "a reviewer who was asked: the row names them, the head says what the forge says", when: c => c.asked && c.state !== "clean" && !(c.state === "behind" && c.review !== "required") || c.review === "required",
    row: /^Waiting on Dana$/, head: /^(Review required from Dana|Merge status unknown|Blocked, GitHub gives no reason|Pipeline must pass)$/ },
];
/** The merge icon and its hover say the merge state alone, whatever the checks, the reviewers or who merges. */
const ICON: Record<string, [icon: RegExp, tip: RegExp]> = {
  clean: [/^Can merge$/, /^Merge: can merge into main$/], behind: [/^Behind main$/, /^Can't merge yet: behind main, update the branch$/], unknown: [/^Merge status unknown$/, /^Merge status unknown$/],
  blocked: [/^Blocked(: (Needs review|Pipeline running|Pipeline must pass)|, GitHub gives no reason)$/, /^Can't merge yet: (Needs review|Pipeline running|Pipeline must pass|GitHub gives no reason)$/],
};

test("row, narrow row, head, icon and hover agree in every merge state, but where they differ on purpose", () => {
  const cases: [Omit<Case, "section">, InboxPr][] = [];
  const both = [true, false];
  for (const state of ["clean", "behind", "blocked", "unknown"]) for (const checks of ["passed", "running", "failed"]) for (const review of ["required", "approved", "none"]) for (const asked of both) for (const write of both)
    cases.push([{ state, checks, review, asked, write }, read({ mergeStateStatus: state.toUpperCase(), reviewDecision: { required: "REVIEW_REQUIRED", approved: "APPROVED", none: null }[review],
      reviewRequests: { nodes: asked ? [{ requestedReviewer: { __typename: "User", login: "dana", name: "Dana Roe" } }] : [] }, repository: { nameWithOwner: "example/app", viewerPermission: write ? "WRITE" : "READ" } },
    [run("unit", checks === "running" ? "IN_PROGRESS" : "COMPLETED", checks === "running" ? null : checks === "failed" ? "FAILURE" : "SUCCESS")])]);
  // GitLab says one status at a time, so these are all its combinations.
  for (const [status, state, checks, review] of [["mergeable", "clean", "none", "none"], ["need_rebase", "behind", "none", "none"], ["not_approved", "blocked", "none", "required"], ["ci_still_running", "blocked", "running", "none"],
    ["ci_must_pass", "blocked", "none", "none"], ["checking", "unknown", "none", "none"]] as const) for (const asked of both) for (const write of both)
    cases.push([{ state, checks, review, asked, write }, parseMrRow({ iid: 7, title: "Export", web_url: "https://gitlab.example.com/acme/web/-/merge_requests/7", state: "opened", author: { username: "kai-dev" }, target_branch: "main",
      source_branch: "export", updated_at: "2026-03-10T09:00:00Z", reviewers: asked ? [{ username: "dana", name: "Dana Roe" }] : [], detailed_merge_status: status }, "gitlab.example.com", "kai-dev", new Set(), new Map([["gitlab.example.com/acme/web", write]]))!]);
  const used = new Set<string>();
  for (const [c, p] of cases) {
    const s = said(p); const at = `${p.repo} ${JSON.stringify(c)}: row "${s.word}", head "${s.head.text}"`;
    const differs = ON_PURPOSE.find(d => d.when({ ...c, section: s.row.section }));
    if (differs) { if (s.word !== s.head.text) used.add(differs.why); assert.match(s.word, differs.row, at); assert.match(s.head.text, differs.head, at); }
    else assert.deepEqual(s.row.word, s.head, at);
    // A narrow row keeps every word but a gray one, which its section says.
    assert.equal(narrowWord(s.row, false)?.text ?? "", s.row.word.tone === "muted" ? "" : s.word, at);
    const [icon, tip] = ICON[c.state]!; assert.match(s.glyph, icon, at); assert.match(s.tip, tip, at);
    if (c.state === "behind" && c.review !== "required" && c.checks !== "failed") assert.deepEqual([s.row.word, s.head, narrowWord(s.row, false)], Array(3).fill({ text: "Behind main", tone: "warning" }), at);
  }
  assert.deepEqual(ON_PURPOSE.filter(d => !used.has(d.why)).map(d => d.why), [], "every listed difference is real");
});

test("a stacked PR whose needed review isn't known waits on the PR below it, whatever GitHub says of its merge", () => {
  for (const mergeStateStatus of ["UNKNOWN", "BLOCKED", "BEHIND"]) {
    const s = said({ ...read({ mergeStateStatus, baseRefName: "feat-a" }), decision: "unknown", basePr: 3 });
    assert.equal(s.word, "Waits on #3", mergeStateStatus); assert.equal(s.head.text, "Waits on #3 below it");
    assert.equal(mergeState(s.row, NOW, true).text, s.head.text, "never being checked");
    assert.equal(s.glyph, { UNKNOWN: "Merge status unknown", BLOCKED: "Blocked, GitHub gives no reason", BEHIND: "Behind feat-a" }[mergeStateStatus]);
  }
});

test("the merge icon's hover says a merged base, as the icon does", () => {
  for (const mergeStateStatus of ["UNKNOWN", "CLEAN", "BEHIND", "BLOCKED"]) {
    const s = said({ ...read({ mergeStateStatus, baseRefName: "feat-a" }), baseMerged: { number: 3, into: "main" } });
    assert.deepEqual([s.head.text, s.word, s.tip], Array(3).fill(s.glyph), mergeStateStatus);
    assert.match(s.tip, /#3/);
  }
});

test("a confirmed blocker says its known reason, and that GitHub gives none when it gives none", () => {
  const blocked = (o: Record<string, unknown> = {}, checks = PASSED) => said(read({ mergeStateStatus: "BLOCKED", ...o }, checks));
  assert.equal(blocked({ reviewDecision: "REVIEW_REQUIRED" }).head.text, "Review required");
  assert.equal(blocked({ reviewDecision: "CHANGES_REQUESTED" }).head.text, "Changes requested");
  const bare = blocked();
  assert.deepEqual(bare.head, { text: "Blocked, GitHub gives no reason", tone: "muted" });
  assert.equal(bare.glyph, bare.head.text); assert.equal(bare.word, bare.head.text); assert.equal(bare.tip, "Can't merge yet: GitHub gives no reason");
  assert.doesNotMatch(JSON.stringify([bare.head, bare.facts, bare.word, bare.tip]), /required|rule/i, "no rule is made up");
  assert.equal(blocked({ repository: { nameWithOwner: "example/app", viewerPermission: "READ" } }).word, bare.head.text, "the row says it to someone who can't merge too");
});

test("a failed or running check that may be optional is said as itself, never as what blocks the merge", () => {
  for (const [check, head] of [[run("lint", "COMPLETED", "FAILURE"), "1 check failed"], [run("lint", "IN_PROGRESS", null), "Checks running"]] as const) {
    const s = said(read({ mergeStateStatus: "BLOCKED" }, [...PASSED, check]));
    assert.equal(s.head.text, head);
    assert.equal(s.glyph, "Blocked, GitHub gives no reason"); assert.equal(s.tip, "Can't merge yet: GitHub gives no reason");
    assert.ok(s.facts.includes("Blocked, GitHub gives no reason"), "the pane still says the merge is blocked");
  }
  // cancelledNames holds only required checks (invariant 855), so one of them does explain it.
  const p = read({ mergeStateStatus: "BLOCKED" });
  assert.equal(said({ ...p, checks: { ...p.checks, cancelledNames: ["deploy"] } }).glyph, "Blocked: 1 check cancelled");
});

test("a blocker GitHub doesn't explain keeps its own mark on the row, which the label queue detection reads", () => {
  assert.equal(read({ mergeStateStatus: "BLOCKED" }).blockedBy, "Required checks or rules");
  assert.equal(read({ mergeStateStatus: "UNKNOWN" }).blockedBy, undefined);
});

test("a row from a host on an older version says the same", () => {
  // What 2.10.0-beta.7 sent: a reason on every BLOCKED row, none on any other state it called blocked.
  const { blockedBy: _, ...old } = read({ mergeStateStatus: "BLOCKED" });
  assert.equal(said({ ...old, blockedBy: "Required checks or rules" }).head.text, "Blocked, GitHub gives no reason");
  const s = said(old);
  assert.deepEqual([s.head.text, s.glyph, s.word, s.tip], Array(4).fill("Merge status unknown"));
  assert.equal(said({ ...old, mergeable: "behind" }).head.text, "Behind main");
  assert.equal(said({ ...old, repo: "gitlab.example.com/acme/web" }).head.text, "Merge status unknown");
});

test("a GitLab row from an older host says its pipeline is running, and unknown where the row can't tell", () => {
  // What 2.10.0-beta.7's worker sent for ci_still_running: no reason, but the checks say it. For checking,
  // status_checks_must_pass and merge_request_blocked it sent one and the same row, so nothing there says blocked.
  const { blockedBy: _, ...p } = read({ mergeStateStatus: "BLOCKED" });
  const old = { ...p, repo: "gitlab.example.com/acme/web", checks: { state: "none", passed: 0, failed: 0, running: 0, failedNames: [] } } satisfies InboxPr;
  const running = said({ ...old, checks: { ...old.checks, state: "running" } });
  assert.deepEqual([running.head.text, running.glyph, running.tip], ["Pipeline running", "Blocked: Pipeline running", "Can't merge yet: Pipeline running"]);
  assert.equal(mergeState(running.row, NOW, true).text, "Pipeline running", "never being checked");
  assert.equal(said(old).glyph, "Merge status unknown");
});

test("over several hosts only the rows of a host that is reading are being checked", () => {
  const view = (n: number, reading: boolean, workspace?: string) => ({ prs: [{ ...read({ number: n, mergeStateStatus: "UNKNOWN" }), ...(workspace ? { workspace } : {}) }], logins: ME, seen: {}, at: NOW, error: null, waitUntil: null, outcomes: {}, reading }) as never;
  const merged = (a: boolean, b: boolean) => mergeInboxViews([{ hostId: "a", view: view(1, a) }, { hostId: "b", view: view(2, b, "w2") }], "a").view.readingKeys;
  assert.deepEqual(merged(false, true), ["example/app#2"]);
  assert.deepEqual(merged(true, false), ["example/app#1"]);
  assert.equal(merged(false, false), undefined);
});

test("GitHub's rows are never being checked while its limit holds their host's reads", () => {
  const view = (n: number, waitUntil: number | null) => ({ prs: [{ ...read({ number: n, mergeStateStatus: "UNKNOWN" }), workspace: `w${n}` }, { ...read({ number: n }), repo: "gitlab.example.com/acme/web" }],
    logins: ME, seen: {}, at: NOW, error: null, waitUntil, outcomes: {}, reading: true }) as never;
  const held = (v: Parameters<typeof githubHeld>[0], key: string, now = NOW) => githubHeld(v, key, now);
  assert.equal(held(view(1, NOW + 1), "example/app#1"), true);
  assert.equal(held(view(1, NOW + 1), "example/app#1", NOW + 1), false, "the limit reset");
  assert.equal(held(view(1, NOW + 1), "gitlab.example.com/acme/web#1"), false, "GitLab still reads");
  assert.equal(held(view(1, null), "example/app#1"), false);
  for (const [a, b] of [[NOW + 1, null], [null, NOW + 1]] as const) {
    const merged = mergeInboxViews([{ hostId: "a", view: view(1, a) }, { hostId: "b", view: view(2, b) }], "a").view;
    assert.deepEqual(["example/app#1", "example/app#2"].map(k => held(merged, k)), [!!a, !!b], "each row by its own host");
  }
});

test("a known reason stays while the merge state is unknown", () => {
  const unknown = { mergeStateStatus: "UNKNOWN", mergeable: "UNKNOWN" };
  assert.equal(said(read({ ...unknown, reviewDecision: "REVIEW_REQUIRED" })).head.text, "Review required");
  assert.equal(said(read(unknown, [run("lint", "COMPLETED", "FAILURE")])).head.text, "1 check failed");
  assert.equal(said(read({ ...unknown, mergeable: "CONFLICTING" })).head.text, "Conflicts with the base branch");
});

test("a GitLab merge request still being checked reads unknown; its own reasons stay", () => {
  const mr = (o: Record<string, unknown>) => parseMrRow({ iid: 7, title: "Export", web_url: "https://gitlab.example.com/acme/web/-/merge_requests/7", state: "opened",
    author: { username: "kai-dev" }, target_branch: "main", source_branch: "export", updated_at: "2026-03-10T09:00:00Z", reviewers: [], ...o },
  "gitlab.example.com", "kai-dev", new Set(), new Map([["gitlab.example.com/acme/web", true]]))!;
  assert.equal(said(mr({ detailed_merge_status: "checking" })).head.text, "Merge status unknown");
  assert.equal(said(mr({ detailed_merge_status: "need_rebase" })).head.text, "Behind main");
  assert.equal(said(mr({ detailed_merge_status: "ci_must_pass" })).head.text, "Pipeline must pass");
  assert.equal(said(mr({ detailed_merge_status: "jira_association_missing" })).head.text, "Required checks or rules");
  assert.equal(said(mr({ detailed_merge_status: "status_checks_must_pass" })).head.text, "Status checks must pass");
  assert.equal(said(mr({ detailed_merge_status: "merge_request_blocked" })).head.text, "Blocked by another merge request");
  const running = said(mr({ detailed_merge_status: "ci_still_running" }));
  assert.equal(running.head.text, "Pipeline running"); assert.equal(running.glyph, "Blocked: Pipeline running");
});

test("every GitLab status that blocks a merge says a reason, and reads as the workspace's own merge state does", () => {
  const raw = (o: Record<string, unknown>) => ({ iid: 7, title: "Export", web_url: "https://gitlab.example.com/acme/web/-/merge_requests/7", state: "opened",
    author: { username: "kai-dev" }, target_branch: "main", source_branch: "export", updated_at: "2026-03-10T09:00:00Z", reviewers: [], ...o });
  const row = (o: Record<string, unknown>) => parseMrRow(raw(o), "gitlab.example.com", "kai-dev", new Set(), new Map([["gitlab.example.com/acme/web", true]]))!;
  // A status GitLab adds later: blocked, by a check of GitLab's that has no words here yet.
  const added = said(row({ detailed_merge_status: "some_future_check" }));
  assert.deepEqual([added.head.text, added.glyph, added.word, added.tip], ["A GitLab merge check", "Blocked: A GitLab merge check", "A GitLab merge check", "Can't merge yet: A GitLab merge check"]);
  assert.equal(refuseWhy("merge", added.row), "not ready");
  // Older GitLab's names.
  assert.equal(said(row({ detailed_merge_status: "external_status_checks" })).head.text, "Status checks must pass");
  assert.equal(said(row({ detailed_merge_status: "policies_denied" })).head.text, "Security policy violations");
  assert.equal(said(row({ detailed_merge_status: "broken_status" })).head.text, "Conflicts with the base branch");
  assert.equal(said(row({ merge_status: "cannot_be_merged" })).head.text, "Conflicts with the base branch", "GitLab before detailed_merge_status");
  // GitLab fails it for a deleted source branch too, so the words name both.
  assert.equal(said(row({ detailed_merge_status: "commits_status" })).head.text, "Source branch is missing or has no commits");
  for (const status of ["checking", "unchecked", "preparing", "approvals_syncing"]) assert.equal(said(row({ detailed_merge_status: status })).head.text, "Merge status unknown", status);
  // Before detailed_merge_status, "can be merged" speaks of conflicts only: no reason, and never Ready to merge.
  for (const o of [{}, { merge_status: "can_be_merged" }]) { const s = said(row(o)); assert.equal(s.head.text, "Merge status unknown"); assert.equal(refuseWhy("merge", s.row), "not ready"); }
});

test("the next read of the same head turns unknown into Ready to merge, with one request per read", async () => {
  let status = "UNKNOWN", requests = 0, now = NOW;
  const deps: PrInboxDeps = {
    dir: DIR, now: () => now, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => { throw new Error("no read of one PR"); } }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => {
      requests++;
      return { data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 2, resetAt: "2026-03-10T13:00:00Z" },
        open: { nodes: [node({ mergeStateStatus: status })] }, requested: { nodes: [] }, reviewed: { nodes: [] }, merged: { nodes: [] } } };
    } }),
    act: async () => { throw new Error("no action"); },
  } as PrInboxDeps;
  const inbox = trackPersistence(DIR, new PrInbox(deps));
  const head = async () => { const v = await inbox.read({ fresh: true, wait: true }); const p = v.prs[0]!; return { sha: p.headSha, ...said(p) }; };
  const before = await head(); const first = requests;
  assert.equal(before.head.text, "Merge status unknown"); assert.equal(before.row.primary?.action, "auto_merge");
  status = "CLEAN"; now += 10 * 60_000;
  const after = await head();
  assert.equal(after.sha, before.sha); assert.equal(requests, first * 2, "no request beyond the read itself");
  assert.deepEqual(after.head, { text: "Ready to merge", tone: "approved" }); assert.equal(after.glyph, "Can merge");
  assert.equal(after.row.section, "ready"); assert.equal(refuseWhy("merge", after.row), null);
});
