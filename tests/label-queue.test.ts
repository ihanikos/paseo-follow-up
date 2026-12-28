import test from "node:test";
import assert from "node:assert/strict";
import { rm, tempDir, testStore, fileTempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi, checkedGraphql } from "./support/checked-graphql";
import { until } from "./support/until";
import { labelClashes, mergeQueueSettingSchema, NO_QUEUE, QUEUE_LANDING_MS, coveredBelow, landing, nextStepOf, prQueueState, queueCheckOf, queueSettingsLine, queueState, queueWords, requeue, resolveQueue, splitQueueCheck, type RepoQueue } from "../shared/merge-queue";
import { buildInbox, mergeState, mergeWhenReadyShown, narrowWord, outcomeOver, queueMoving, railPill, refuseWhy, statusGlyphs, type InboxPr } from "../shared/pr-inbox";
import { mergeBlockers } from "../shared/pr-actions";
import { mergeScope, mergeWords } from "../shared/merge-click";
import { heldMerges, needsYou, queueFixing } from "../shared/attention";
import { undoToast } from "../shared/pr-undo";
import { prRowStatus } from "../shared/pr-status";
import { setReviewRules } from "../shared/pr-workflow";
import { mergedParent, QUEUE_RETRY_MS, repairable } from "../shared/send-decision";
import { watchVerdict, type CheckWatch, type WatchedPr } from "../shared/check-watch";
import { LOOK_WAIT_MS, QueueReads, withQueueRead, type QueuedPr } from "../server/queue-reads";
import { detectQueue, LabelQueues, likelyLabels, likelyOthers, SURE_MS, SURE_STACKS, UNSURE_MS } from "../server/label-queues";
import { Github, parsePr } from "../server/github";
import { PrActions, mergeRoute } from "../server/pr-actions";
import { PrInbox, factsOf, parsePrNode, type PrInboxDeps } from "../server/pr-inbox";
import { AgentActions } from "../server/agent-actions";
import { BrowserBridge } from "../server/browser-bridge";
import { Store } from "../server/store";
import { Engine } from "../server/engine";
import { QueueNext } from "../server/queue-next";
import { sendWords } from "../shared/pr-menu";
import { tasksFor } from "../server/tasks";
import type { Pr, Snapshot } from "../shared/model";
import { pr, snapshot, workspace } from "./fixtures";

// A repository that merges by a label. Invented data only: `example/app`, the label `merge`, the queue app `acme-queue`.
const NOW = Date.now(); const H = 3_600_000;
const LQ: RepoQueue = { kind: "label", label: "merge", check: "acme-queue", from: "history" };
const OTHER: RepoQueue = { kind: "other", label: null, check: "acme-queue", from: "rules" };

// ── What a repository's own rule and landed PRs show ──────────────────────────

type Node = Record<string, any>;
const app = (slug: string) => ({ actor: { __typename: "App", slug }, bypassMode: "ALWAYS" });
const rules = (bypass: Node[] | null, enforcement = "ACTIVE") => ({ nodes: [{ type: "UPDATE", repositoryRuleset: { enforcement, bypassActors: bypass && { nodes: bypass } } }] });
const label = (name: string, by = "User") => ({ __typename: "LabeledEvent", label: { name }, actor: { __typename: by } });
const moved = (from: string) => ({ __typename: "BaseRefChangedEvent", previousRefName: from });
const checkRun = (name: string, slug: string) => ({ __typename: "CheckRun", name, checkSuite: { app: { slug } } });
/** One landed (or open) PR of the queue: `by` null is a lower PR, which GitHub shows as merged by nobody. */
const landed = (n: number, o: { by?: string | null; user?: string; events?: Node[]; base?: string; checks?: Node[] } = {}): Node => ({
  number: n, mergedAt: new Date(NOW - n * H).toISOString(), headRefName: `b${n}`, baseRefName: o.base ?? "main",
  mergedBy: o.user ? { __typename: "User", login: o.user } : o.by === null ? null : { __typename: "Bot", login: o.by ?? "acme-queue" },
  labelled: { nodes: o.events ?? [label("merge")] },
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: o.checks ?? [checkRun("acme-queue", "acme-queue"), checkRun("test", "github-actions")] } } } }] },
});
const repo = (o: { bypass?: Node[] | null; landed: Node[]; open?: Node[]; labels?: Node[]; enforcement?: string; norules?: boolean }): Node => ({
  defaultBranchRef: { name: "main", rules: o.norules ? { nodes: [] } : rules(o.bypass === undefined ? [app("acme-queue")] : o.bypass, o.enforcement) },
  labels: { nodes: o.labels ?? [{ name: "bug", description: "" }, { name: "merge", description: "Merges the PR when its checks pass" }, { name: "merge-queue", description: "" }] },
  landed: { nodes: o.landed }, open: { nodes: o.open ?? [] },
});
const singles = (n: number, o: Parameters<typeof landed>[1] = {}) => Array.from({ length: n }, (_, i) => landed(i + 1, o));

test("1234: a label is sure only when every landed stack carries the same one label, put on by a person", () => {
  assert.deepEqual(detectQueue(repo({ landed: singles(SURE_STACKS) })).queue, LQ);
  assert.equal(detectQueue(repo({ landed: singles(SURE_STACKS - 1) })).queue?.kind, "other", "too few landings to be sure");
  const one = singles(SURE_STACKS); one[2] = landed(3, { events: [] });
  assert.equal(detectQueue(repo({ landed: one })).queue?.kind, "other", "one landed without it");
  assert.equal(detectQueue(repo({ landed: singles(6, { events: [label("merge"), label("bug")] }) })).queue?.kind, "other", "two labels on all of them: which one merges is a guess");
  assert.equal(detectQueue(repo({ landed: singles(6, { events: [label("merge", "Bot")] }) })).queue?.kind, "other", "a label the app sets is its output");
  assert.equal(detectQueue(repo({ landed: singles(6, { checks: [] }) })).queue?.kind, "other", "no check of the app's on them");
  assert.equal(detectQueue(repo({ landed: singles(6), labels: [{ name: "bug" }] })).queue?.kind, "other", "a label the repository no longer has");
});

test("1234: the label on a stack's top PR covers the ones under it, landed or not", () => {
  // b1 is the top; b11 and b12 landed under it. GitHub shows those as merged by nobody and moved their base onto main.
  const stack = [landed(1, { events: [label("merge"), moved("b11")] }), landed(11, { by: null, events: [moved("b12")] }), landed(12, { by: null, events: [] })];
  assert.deepEqual(detectQueue(repo({ landed: [...stack, ...singles(6).slice(1)] })).queue, LQ);
  assert.equal(detectQueue(repo({ landed: stack })).queue?.kind, "other", "one stack is one stack, however many PRs it had");
  // Part of a stack landed; its top, which has the label, is still open.
  const part = [...singles(5), landed(4.5, { by: null, events: [] })]; part[5]!.headRefName = "low";
  const open = { ...landed(20, { base: "low" }), mergedAt: null, mergedBy: null };
  assert.deepEqual(detectQueue(repo({ landed: part, open: [open] })).queue, LQ);
  assert.equal(detectQueue(repo({ landed: part })).queue?.kind, "other");
});

test("1234: a repository that just switched reads as merging another way, never as its old queue's label", () => {
  // The rule names the new app; every landing is still the old way (Graphite merges as the person).
  const switched = detectQueue(repo({ landed: singles(20, { user: "mo-dev", events: [label("merge-queue")] }) }));
  assert.equal(switched.queue?.kind, "other");
  assert.equal(switched.queue?.label, null);
  assert.deepEqual(switched.likely, ["merge", "merge-queue"], "listed for the developer, the described one first");
  assert.deepEqual(resolveQueue({ graphite: true, labels: [{ name: "merge-queue" }], found: switched.queue }), switched.queue, "found comes before the label Graphite's old queue left behind");
});

test("1234: people or Graphite merging, or no rule on main, changes nothing", () => {
  const people = singles(20, { user: "mo-dev" });
  assert.equal(detectQueue(repo({ landed: singles(20), norules: true })).queue, null);
  assert.equal(detectQueue(repo({ landed: singles(20), enforcement: "EVALUATE" })).queue, null, "a rule that isn't enforced");
  assert.equal(detectQueue(repo({ bypass: [app("graphite-app")], landed: people })).queue, null);
  assert.equal(detectQueue(repo({ bypass: null, landed: people })).queue, null, "who may push isn't shown, and people merged the newest");
  assert.deepEqual(detectQueue(repo({ bypass: null, landed: singles(20) })).queue, LQ, "not shown, but one app merged the newest");
  assert.equal(detectQueue(repo({ bypass: [app("acme-queue"), { actor: { __typename: "Team" }, bypassMode: "ALWAYS" }], landed: people })).queue, null, "a team may push too, and does");
  assert.equal(detectQueue(null).queue, null);
});

test("1234: likely labels never suggest one that stops a merge or asks for a person", () => {
  assert.deepEqual(likelyLabels([{ name: "do-not-merge" }, { name: "merge-blocked", description: "The queue needs a person" }, { name: "docs" }, { name: "merge" }]), ["merge"]);
  assert.deepEqual(likelyLabels([{ name: "automerge" }, { name: "autoland", description: "Lands it" }, { name: "readyToMerge" }, { name: "emergency" }]), ["autoland", "automerge", "readyToMerge"]);
  assert.deepEqual(likelyLabels([{ name: "landing-page" }, { name: "go", description: "Pushes it to main when green" }, { name: "synced", description: "Rebased onto main" }]), ["go"]);
});

test("1234: a label on every PR that doesn't say it merges is listed first, never used", () => {
  const found = (name: string, description: string) => detectQueue(repo({ landed: singles(6, { events: [label(name)] }), labels: [{ name, description }, { name: "merge", description: "" }] }));
  const reviewed = found("reviewed", "A person checked this");
  assert.equal(reviewed.queue?.kind, "other"); assert.equal(reviewed.queue?.check, "acme-queue"); assert.deepEqual(reviewed.likely, ["reviewed", "merge"]);
  assert.equal(found("go", "Lands the PR").queue?.label, "go");
  assert.equal(found("automerge", "").queue?.label, "automerge");
});

test("1234: people who may bypass the rule on a PR, and merge there, keep today's Merge", () => {
  const team = { actor: { __typename: "Team" }, bypassMode: "PULL_REQUEST" };
  assert.equal(detectQueue(repo({ bypass: [app("release-bot"), team], landed: singles(20, { user: "mo-dev" }) })).queue, null);
  assert.deepEqual(detectQueue(repo({ bypass: [app("acme-queue"), team], landed: singles(6) })).queue, LQ, "the app merges, so it is the queue's");
});

test("1234: a sure answer read again follows a renamed or replaced label, and outlives one PR that landed otherwise", () => {
  const named = (name: string) => singles(6, { events: [label(name)] }); const have = [{ name: "merge", description: "" }, { name: "land-it", description: "" }];
  assert.equal(detectQueue(repo({ landed: named("land-it"), labels: [have[1]!] }), LQ).queue?.label, "land-it");
  assert.equal(detectQueue(repo({ landed: [...named("land-it").slice(0, 4), ...singles(12).slice(4)], labels: have }), LQ).queue?.kind, "other", "most of the newest have another label");
  const one = singles(6); one[1] = landed(2, { events: [] });
  assert.equal(detectQueue(repo({ landed: one })).queue?.kind, "other"); assert.deepEqual(detectQueue(repo({ landed: one }), LQ).queue, LQ);
  assert.equal(detectQueue(repo({ landed: one, labels: [have[1]!] }), LQ).queue?.kind, "other", "the label is gone");
});

test("1234: a queued PR's row leaves the queue's check out of the running ones past its page, by GitHub's counts", () => {
  const node = (labels: string[], running: number) => pageNode(1, { labels: { nodes: labels.map(name => ({ name })) }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: {
    checkRunCountsByState: [{ state: "SUCCESS", count: 51 }, { state: "IN_PROGRESS", count: running }], statusContextCountsByState: [], nodes: [run("test", "COMPLETED", "SUCCESS")] } } } }] } });
  const state = (labels: string[], running: number) => parsePrNode(node(labels, running), ["kai-dev"], new Set(), LQ)!.checks.state;
  assert.equal(state(["merge"], 1), "passed"); assert.equal(state(["merge"], 2), "running", "one of its own still runs"); assert.equal(state([], 1), "running", "not queued: it is the PR's");
});

test("1234: a label the repository no longer has is never added, since GitHub would make it", async () => {
  const ran: string[][] = []; let status: number | null = null; const again: string[] = [];
  const github = new Github(async args => { ran.push(args); return ""; }, undefined, undefined, checkedApi({ async graphql() { return {}; }, async rest(_r: string, path: string) { assert.equal(path, "repos/example/app/labels/merge%20it"); if (status) throw Object.assign(new Error(`HTTP ${status}`), { status }); return {}; } }) as never);
  github.labelQueues = { ...known(LQ), detect: async (r: string) => { again.push(r); return LQ; } };
  await github.queueLabel(tracked(1), "merge it", true); assert.equal(ran.length, 1);
  status = 404; await assert.rejects(github.queueLabel(tracked(1), "merge it", true), /has no label merge it any more, so nothing was added/); assert.deepEqual(again, ["example/app"]);
  status = 502; await assert.rejects(github.queueLabel(tracked(1), "merge it", true), /nothing was added/); assert.equal(ran.length, 1);
  await github.queueLabel(tracked(1), "merge it", false); assert.equal(ran.length, 2, "taking one off needs no look");
  const off = (stderr: string) => new Github(async () => { throw Object.assign(new Error("gh failed"), { stderr }); }).queueLabel(tracked(1), "merge it", false);
  await off("gh: Label does not exist (HTTP 404)"); await assert.rejects(off("gh: Not Found (HTTP 404)"), /GitHub refused it/, "only a label already gone counts as taken off");
});

test("1234: a setting without a check takes the one the repository shows", () => {
  const setting = { kind: "label" as const, label: "ship" }; const want = { kind: "label", label: "ship", check: "acme-queue", from: "setting" };
  for (const found of [OTHER, LQ]) assert.deepEqual(resolveQueue({ setting, graphite: false, found }), want);
  assert.deepEqual(requeue({ queue: { kind: "label", label: "old", check: "old-check", from: "setting" } }, setting), { kind: "label", label: "ship", from: "setting" }, "an earlier setting's check isn't detection");
  assert.equal((resolveQueue({ setting: { ...setting, check: "mine" }, graphite: false, found: LQ })).check, "mine");
});

test("1234: an answer is kept on disk: a sure one for a week, an unsure one for a day, a failure rests", async () => {
  const dir = await fileTempDir("label-queues-"); let now = NOW; let reply: unknown = repo({ landed: singles(1) }); let fail = false;
  const api = checkedApi({ graphql: async () => { if (fail) throw new Error("HTTP 502"); return { data: { repository: reply } }; } });
  const a = testStore(LabelQueues, dir, api as never, () => now); const changed: string[] = []; a.onChanged = r => { changed.push(r); };
  assert.equal(a.known("example/app"), null);
  assert.equal((await a.detect("example/app"))?.kind, "other");
  assert.deepEqual(changed, ["example/app"]);
  await a.detect("Example/App"); assert.equal(a.reads, 1, "still current");
  now += UNSURE_MS + 1; reply = repo({ landed: singles(6) });
  assert.deepEqual(await a.detect("example/app"), LQ); assert.equal(a.reads, 2);
  now += SURE_MS - 1; await a.detect("example/app"); assert.equal(a.reads, 2, "sure stays a week");
  now += 2; await a.detect("example/app"); assert.equal(a.reads, 3, "then it is read again"); assert.equal(a.asked("example/app"), true); assert.equal(a.asked("example/web"), false);
  await a.flush();
  const b = testStore(LabelQueues, dir, api as never, () => now); await b.load();
  assert.deepEqual(b.known("example/app"), LQ, "after a restart");
  fail = true; assert.deepEqual(await b.detect("example/app", true), LQ, "a failed Check again keeps what is known");
  await b.detect("example/web"); await b.detect("example/web"); assert.equal(b.reads, 2, "a failing read rests");
  b.forget("example/app"); assert.equal(b.known("example/app"), null); await b.flush();
});

// ── The setting, the words ───────────────────────────────────────────────────

test("1234: the developer's setting wins, and survives a cleared override", () => {
  const set = resolveQueue({ setting: { kind: "label", label: "ship", check: "acme-queue" }, graphite: true, labels: [{ name: "merge-queue" }], found: LQ });
  assert.deepEqual(set, { kind: "label", label: "ship", check: "acme-queue", from: "setting" });
  assert.deepEqual(resolveQueue({ setting: { kind: "none" }, graphite: false, found: OTHER }), { kind: "none", label: null, from: "setting" });
  assert.deepEqual(requeue({ queue: set }, null, LQ), LQ);
  assert.deepEqual(requeue({ queue: set }, null), NO_QUEUE, "an override's label isn't detection");
  assert.deepEqual(requeue({ queue: LQ }, null), LQ);
  assert.deepEqual(resolveQueue({ githubQueue: true, graphite: false, found: LQ }).kind, "github", "GitHub's own queue is certain");
  assert.match(queueSettingsLine(LQ).text, /label merge/);
  assert.equal(queueSettingsLine(OTHER).text, "Merges another way here");
});

test("1234: a queued PR says the queue's own line, as written, with its page", () => {
  const check = queueCheckOf({ title: "Testing in batch 12", detailsUrl: "https://queue.example.com/12" })!;
  const s = queueState({ open: true, labels: ["merge"], check }, LQ, NOW)!;
  assert.deepEqual(s, { state: "queued", position: null, line: "Testing in batch 12", url: "https://queue.example.com/12" });
  assert.equal(queueWords(s).text, "Testing in batch 12");
  assert.equal(queueWords(queueState({ open: true, labels: ["Merge"] }, LQ, NOW)!).text, "Queued", "no line yet");
  assert.equal(queueState({ open: true, labels: [], check }, LQ, NOW), null, "a check without the label isn't in the queue");
  assert.equal(queueState({ open: true, labels: ["merge"], check }, OTHER, NOW), null);
  assert.equal(queueCheckOf({ title: "x", detailsUrl: "javascript:alert(1)" })?.url, null);
});

test("1234: the PRs under a labelled one are covered, those above it aren't", () => {
  const row = (number: number, base: string, labels: string[] = [], open = true) => ({ repo: "example/app", number, open, head: `b${number}`, base, labels, queue: LQ });
  const rows = [row(1, "main"), row(2, "b1"), row(3, "b2", ["merge"]), row(4, "b3")];
  assert.deepEqual([...coveredBelow(rows)].map(([r, n]) => [r.number, n]), [[2, 3], [1, 3]]);
  assert.equal(coveredBelow([row(1, "b2", ["merge"]), row(2, "b1")]).size, 1, "a loop ends");
  assert.equal(coveredBelow(rows.map(r => ({ ...r, queue: OTHER }))).size, 0);
});

// ── The queue's check is never one of the PR's checks ─────────────────────────

const run = (name: string, status: string, conclusion: string | null, o: Node = {}): Node => ({ __typename: "CheckRun", name, status, conclusion, ...o });
const MINE = run("acme-queue", "IN_PROGRESS", null, { title: "Queued, 3rd in line", detailsUrl: "https://queue.example.com/3" });
const full = (checks: Node[], o: Node = {}): Node => ({
  number: 1, title: "Change", url: "https://github.com/example/app/pull/1", state: "OPEN", headRefOid: "h1", headRefName: "b1", baseRefName: "main", isDraft: false, mergeable: "MERGEABLE", mergeStateStatus: "BLOCKED", reviewDecision: "APPROVED",
  author: { login: "kai-dev" }, reviewRequests: { pageInfo: { hasNextPage: false }, nodes: [] }, latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] }, reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
  labels: { nodes: [{ name: "merge" }] }, commits: { nodes: [{ commit: { oid: o.headRefOid ?? "h1", statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: checks } } } }] }, ...o,
});

test("1234: whatever state it is in, the queue's check never counts: a PR's CI finishes while it is queued", () => {
  for (const mine of [MINE, run("acme-queue", "COMPLETED", "FAILURE"), run("acme-queue", "COMPLETED", "CANCELLED"), run("Acme-Queue", "QUEUED", null)]) {
    const s = parsePr(full([run("test", "COMPLETED", "SUCCESS"), mine]), "main", new Date(NOW).toISOString(), ["test", "acme-queue"], LQ);
    assert.deepEqual([s.checksPending, s.checksRunning, s.failedChecks, s.otherFailedChecks, s.cancelledChecks, s.missingChecks, s.checksSeen], [false, false, [], [], undefined, undefined, 1]);
    // wait_for_checks reads the same snapshot: out of the queue it ends when the PR's own checks do.
    const watch = { id: "w", agentId: "a", workspaceId: "ws", prKey: "example/app#1", url: "", createdAt: new Date(NOW - 5e3).toISOString(), until: new Date(NOW + H).toISOString(), answering: false, runningHead: "h1" };
    assert.equal(watchVerdict(watch, { key: "example/app#1", repo: "example/app", number: 1, error: null, snapshot: { ...s, labels: [] } } as WatchedPr, NOW, null).fire?.kind, "passed");
  }
  assert.deepEqual(parsePr(full([MINE]), "main", "", [], LQ).queueCheck, { title: "Queued, 3rd in line", url: "https://queue.example.com/3" });
  assert.equal(parsePr(full([MINE]), "main", "", [], null).checksRunning, true, "another repository's check of that name is a check");
  const unknown = parsePr(full([run("test", "COMPLETED", "SUCCESS"), MINE]), "main", "", [], OTHER);
  assert.equal(unknown.checksRunning, false, "left out as soon as the app is known, before its label is");
  assert.equal(splitQueueCheck([{ name: "test" }], LQ).checks.length, 1);
});

const pageNode = (n: number, o: Node = {}): Node => ({
  __typename: "PullRequest", id: `N${n}`, number: n, title: `Change ${n}`, url: `https://github.com/example/app/pull/${n}`, state: "OPEN", isDraft: false, updatedAt: "2026-03-10T09:00:00Z", additions: 6, deletions: 2, changedFiles: 1,
  baseRefName: "main", headRefName: `b${n}`, headRefOid: `h${n}`, author: { login: "kai-dev", name: "Kai Doe" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE", defaultBranchRef: { name: "main" } },
  reviewDecision: "APPROVED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [{ commit: { committedDate: "2026-03-10T08:00:00Z", statusCheckRollup: { contexts: { nodes: [run("test", "COMPLETED", "SUCCESS")] } } } }] },
  reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] }, ...o,
});
const checksOn = (nodes: Node[]) => ({ commits: { nodes: [{ commit: { committedDate: "2026-03-10T08:00:00Z", statusCheckRollup: { contexts: { nodes } } } }] } });

test("1234: the page's row and the pane's list leave the queue's check out too", () => {
  const p = parsePrNode(pageNode(1, checksOn([run("test", "COMPLETED", "SUCCESS"), MINE])), ["kai-dev"], new Set(), LQ)!;
  assert.deepEqual([p.checks.state, p.checks.passed, p.checks.running], ["passed", 1, 0]);
  assert.equal(p.queueCheck?.title, "Queued, 3rd in line");
  assert.deepEqual(factsOf(pageNode(1, checksOn([run("test", "COMPLETED", "SUCCESS"), MINE])), LQ).checks.map(c => c.name), ["test"]);
});

// ── Joining: the rows, the plan, the write ───────────────────────────────────

const inboxPr = (n: number, o: Partial<InboxPr> = {}): InboxPr => ({ ...parsePrNode(pageNode(n), ["kai-dev"], new Set())!, updatedAt: NOW - H, pushedAt: NOW - H, mergeable: "clean", blockedBy: undefined, queue: LQ, ...o });
const box = (prs: InboxPr[]) => buildInbox({ prs, logins: ["kai-dev"], now: NOW });
const at = (b: ReturnType<typeof box>, n: number) => b.rows.get(`example/app#${n}`)!;
const stackOf3 = (o: Partial<InboxPr>[] = []) => [inboxPr(250, o[0]), inboxPr(251, { baseRef: "b250", ...o[1] }), inboxPr(252, { baseRef: "b251", ...o[2] })];

test("1234: each row of a stack says how many PRs its click lands; one not approved yet may join too", () => {
  const b = box(stackOf3());
  assert.deepEqual([250, 251, 252].map(n => at(b, n).primary?.label), ["Add to merge queue", "Add 2 to merge queue", "Add 3 to merge queue"]);
  const waiting = box([inboxPr(260, { decision: "required", reviewers: [{ login: "ana-r", state: "waiting" }], checks: { state: "running", passed: 0, failed: 0, running: 1, failedNames: [] } })]);
  assert.equal(at(waiting, 260).section, "waiting");
  assert.deepEqual(at(waiting, 260).primary, { action: "merge", label: "Add to merge queue" }, "in Auto-merge's place");
  assert.equal(refuseWhy("merge", at(waiting, 260)), null);
  assert.equal(refuseWhy("auto_merge", at(waiting, 260)), "merges through a queue");
  for (const [why, o] of [["conflicts", { mergeable: "conflicts" }], ["checks failed", { checks: { state: "failed", passed: 0, failed: 1, running: 0, failedNames: ["test"] } }], ["draft", { draft: true }], ["changes requested", { decision: "changes" }], ["waits on maintainers", { canMerge: false }]] as [string, Partial<InboxPr>][]) {
    assert.equal(refuseWhy("merge", at(box([inboxPr(261, o)]), 261)), why);
    assert.notEqual(at(box(stackOf3([o])), 252).primary?.action, "merge", `a PR under it: ${why}`);
  }
});

test("1234: queued PRs sit in Merging, unfolded, with the queue's line; the one above the label keeps its own section", () => {
  const line = { queueCheck: { title: "Testing in batch 12", url: "https://queue.example.com/12" } };
  const b = box(stackOf3([{ queueAbove: 251, ...line }, { labels: ["merge"], ...line }]));
  assert.deepEqual([250, 251, 252].map(n => at(b, n).section), ["merging", "merging", "ready"]);
  assert.deepEqual(at(b, 250).word, { text: "Testing in batch 12", tone: "muted", queue: true, url: "https://queue.example.com/12" });
  assert.equal(b.sections.find(s => s.id === "merging")!.folded, false);
  assert.deepEqual(at(b, 251).primary, { action: "dequeue", label: "Remove from merge queue" });
  assert.equal(at(b, 250).primary, null);
  assert.equal(refuseWhy("dequeue", at(b, 250)), "in the queue with #251");
  assert.equal(at(b, 252).primary?.label, "Add to merge queue", "only what the click adds counts");
  // "Wrong in the pictures": no Merge when ready switch on a queued PR, and its stack says the queue's line.
  assert.equal(mergeWhenReadyShown(at(b, 251)), false);
  assert.equal(railPill(at(b, 250).pr, null).text, "Testing in batch 12");
  assert.equal(mergeState(at(b, 251)).text, "Testing in batch 12");
  assert.equal(box([inboxPr(1, { state: "MERGED", mergedAt: NOW - H })]).sections.find(s => s.id === "merging")!.folded, true, "nothing in the queue: folded as before");
});

test("1234: where the label isn't known the row says so and offers the setting, never a merge", () => {
  const r = at(box([inboxPr(270, { queue: OTHER })]), 270);
  assert.equal(r.section, "ready");
  assert.equal(r.word.text, "Merges another way here"); assert.equal(narrowWord(r, false)?.text, r.word.text, "a phone row says it too");
  assert.deepEqual(r.primary, { action: "set_queue", label: "Set merge queue…" });
  assert.equal(refuseWhy("merge", r), "merges another way here");
  assert.equal(mergeWhenReadyShown(r), false);
  assert.equal(mergeState(r).text, "Merges another way here");
});

const tracked = (n: number, o: Partial<Snapshot> = {}, parent: number | null = null): Pr => pr({ key: `example/app#${n}`, number: n, parent: parent ? `example/app#${parent}` : null,
  snapshot: snapshot({ prWorkflow: "graphite", state: "OPEN", complete: true, mergeStateStatus: "BLOCKED", reviewDecision: "APPROVED", queue: LQ, head: `h${n}`, headBranch: `b${n}`, base: parent ? `b${parent}` : "main", trunk: "main", labels: [], ...o }) });
const three = (o: Partial<Snapshot>[] = []) => [tracked(250, o[0]), tracked(251, o[1], 250), tracked(252, o[2], 251)];

test("1234: GitHub's blocked and a missing approval don't hold a join; a conflict, a failed check and a draft do", () => {
  assert.deepEqual(mergeBlockers(tracked(1)), []);
  assert.deepEqual(mergeBlockers(tracked(1, { reviewDecision: "REVIEW_REQUIRED", checksPending: true })), []);
  assert.deepEqual(mergeBlockers(tracked(1, { conflict: true })), ["Merge conflicts"]);
  assert.deepEqual(mergeBlockers(tracked(1, { failedChecks: ["test"] })), ["Failed required checks"]);
  assert.deepEqual(mergeBlockers(tracked(1, { draft: true })), ["Draft status"]);
  assert.deepEqual(mergeBlockers(tracked(1, { labels: ["merge"] })), ["Already in the merge queue"]);
  assert.equal(mergeBlockers(tracked(1, { queue: OTHER })).length, 1);
  assert.equal(mergeRoute(tracked(1).snapshot), "label");
  assert.equal(mergeRoute(tracked(1, { queue: OTHER, prWorkflow: "github" }).snapshot), "forge");
});

function fake(prs: Pr[]) {
  const calls: string[] = [];
  const github = { observe: async (asked: Pr[]) => new Map(asked.map(p => [p.key, { snapshot: prs.find(x => x.key === p.key)!.snapshot, error: null }])),
    queueLabel: async (p: Pr, l: string, add: boolean) => { calls.push(`${add ? "+" : "-"}${l} #${p.number}`); }, merge: async () => { calls.push("merge"); }, autoMerge: async () => { calls.push("auto"); }, retarget: async () => { calls.push("retarget"); } };
  return { calls, github, graphite: { merge: async () => { calls.push("graphite"); }, invalidate() {} } };
}

test("1234: a stack joins with one label on its top PR, and nothing else is written", async () => {
  const prs = three(); const f = fake(prs);
  const actions = new PrActions(null as never, f.github as never, f.graphite as never, { close() {} } as never);
  const out = await actions.inboxAct("merge", prs, {});
  assert.deepEqual([out.state, out.merge], ["submitted", "queued"], out.result);
  assert.deepEqual(f.calls, ["+merge #252"]);
  assert.match(out.result, /^Added #250, #251, #252 to the merge queue \(label merge\)\.$/);
  // The two under it already queued: the third joins them.
  const more = three([{ queueAbove: 251 }, { labels: ["merge"] }]); const g = fake(more);
  assert.equal((await new PrActions(null as never, g.github as never, g.graphite as never, { close() {} } as never).inboxAct("merge", more, {})).state, "submitted");
  assert.deepEqual(g.calls, ["+merge #252"]);
});

test("1234: a guessed label is never added: with the queue unknown every way to merge is refused before a write", async () => {
  const prs = [tracked(270, { queue: OTHER })];
  for (const action of ["merge", "auto_merge", "fast_track", "dequeue"] as const) {
    const f = fake(prs);
    const out = await new PrActions(null as never, f.github as never, f.graphite as never, { close() {} } as never).inboxAct(action, prs, {});
    assert.equal(out.state, "failed", action);
    assert.deepEqual(f.calls, [], action);
  }
});

test("1234: Remove takes the label off the PR that has it; a PR under it says which one that is", async () => {
  const prs = three([{ queueAbove: 252 }, { queueAbove: 252 }, { labels: ["merge"] }]); const f = fake(prs);
  const actions = new PrActions(null as never, f.github as never, f.graphite as never, { close() {} } as never);
  const low = await actions.inboxAct("dequeue", [prs[0]!], {});
  assert.equal(low.state, "failed"); assert.match(low.result, /in the queue with #252/);
  assert.equal((await actions.inboxAct("dequeue", [prs[2]!], {})).state, "submitted");
  assert.deepEqual(f.calls, ["-merge #252"]);
});

async function tracking(t: { after(f: () => unknown): void }, prs: Pr[], f = fake(prs)) {
  const root = fileTempDir("label-queue-"); const store = testStore(Store, root);
  await store.mutate(s => { s.workspaces.push(workspace({ prs })); });
  const actions = new PrActions(store, f.github as never, f.graphite as never, new BrowserBridge());
  t.after(async () => { await actions.close(); await rm(root, { recursive: true, force: true }); });
  return { store, actions, calls: f.calls };
}

test("1234: the workspace's Merge plans the whole stack, adds one label, and reads as queued", async t => {
  const w = await tracking(t, three());
  const plan = await w.actions.prepare("workspace", "example/app#252", "merge");
  assert.deepEqual(plan.prs.flatMap(p => p.blockers), []);
  const out = await w.actions.confirm(plan.id, "downstack");
  assert.deepEqual([out.state, out.merge], ["submitted", "queued"], out.result);
  assert.deepEqual(w.calls, ["+merge #252"]);
  const auto = await w.actions.prepare("workspace", "example/app#252", "enable_mwr");
  assert.match(auto.prs.at(-1)!.blockers.join(), /through a queue/);
});

test("1234: the ask names its scope, comes only once everything under it would land, and goes once it is queued", () => {
  const scope = mergeScope({ prs: three() }, "example/app#252")!;
  assert.equal(scope.label, "Add 3 to merge queue");
  assert.equal(scope.detail, "Adds the label to #252. #250 and #251 land with it");
  assert.equal(mergeWords(scope, { state: "submitted", result: "", stage: "queued" }).button, "Queued");
  assert.equal(mergeScope({ prs: three() }, "example/app#251")!.detail, "Adds the label to #251. #250 lands with it");
  assert.equal(mergeScope({ prs: three() }, "example/app#250")!.label, "Add #250 to merge queue");
  const asks = (prs: Pr[]) => needsYou(workspace({ prs }), NOW).filter(i => i.kind === "merge").map(i => i.number);
  assert.deepEqual(asks(three()), [252]);
  assert.deepEqual(asks(three([{ reviewDecision: "REVIEW_REQUIRED" }])), [], "one under it still waits for its approval");
  assert.deepEqual(asks(three([{}, {}, { checksPending: true }])), [251]);
  assert.deepEqual(asks(three([{ queueAbove: 252 }, { queueAbove: 252 }, { labels: ["merge"] }])), [], "in the queue: no more ask");
  assert.deepEqual(asks(three([{ queueAbove: 251 }, { labels: ["merge"] }])), [252], "the one above the label still asks");
  assert.deepEqual(heldMerges(workspace({ prs: three([{ queueAbove: 251 }, { labels: ["merge"] }]) }), NOW), []);
  assert.deepEqual(asks([tracked(270, { queue: OTHER })]), []);
});

test("1234: Undo after joining takes the label off the top PR; any other merge has none", () => {
  const r = (n: number, undo = false) => ({ key: `example/app#${n}`, state: "submitted", result: "ok", ...(undo ? { undo: true } : {}) });
  assert.deepEqual(undoToast("merge", [r(250), r(251), r(252, true)]), { message: "Added 3 PRs to the merge queue", runs: [{ action: "dequeue", keys: ["example/app#252"] }] });
  assert.equal(undoToast("merge", [r(252, true)])!.message, "Added #252 to the merge queue");
  assert.equal(undoToast("merge", [r(250)]), null);
});

// ── The page over a whole read ───────────────────────────────────────────────

async function pageBox(t: { after(f: () => unknown): void }, nodes: () => Node[], o: Partial<PrInboxDeps> = {}) {
  const dir = await tempDir(t as never, "label-queue-page-"); const acts: { action: string; chain: number[] }[] = []; const wanted: string[] = [];
  const deps: PrInboxDeps = { dir, now: () => NOW, on: () => true, workspaceOf: async () => null, repoApi: checkedApi({ graphql: async () => { throw new Error("no read expected"); } }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: nodes() }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async (action, chain) => { acts.push({ action, chain: chain.map(p => p.number) }); return { state: "submitted", result: "ok", ...(action === "merge" ? { merge: "queued" } : {}) }; },
    queueFor: (_r, found) => found, labelQueues: { known: () => LQ, want: r => { wanted.push(r); } }, ...o };
  return { box: trackPersistence(dir, new PrInbox(deps)), acts, wanted };
}
const threeNodes = (o: Node[] = []) => [pageNode(250, o[0]), pageNode(251, { baseRefName: "b250", ...o[1] }), pageNode(252, { baseRefName: "b251", ...o[2] })];

test("1234: read whole, a blocked stack is ready to merge, joins by one label and can be undone at once", async t => {
  const { box: b, acts } = await pageBox(t, () => threeNodes());
  const v = await b.read({ wait: true });
  const inbox = buildInbox({ ...v, now: NOW } as never);
  assert.deepEqual([250, 251, 252].map(n => at(inbox, n).section), ["ready", "ready", "ready"]);
  assert.equal(at(inbox, 252).primary?.label, "Add 3 to merge queue");
  const out = await b.batch("merge", ["example/app#252"]);
  assert.deepEqual(acts, [{ action: "merge", chain: [250, 251, 252] }]);
  assert.deepEqual(out.results.filter(r => r.undo).map(r => r.key), ["example/app#252"]);
  // GitHub's search hasn't seen the label yet: the page's own write is what the Undo reads.
  const undo = await b.batch("dequeue", ["example/app#252"]);
  assert.deepEqual(undo.refused, []); assert.equal(acts.at(-1)!.action, "dequeue");
  assert.deepEqual((await b.plan("merge", ["example/app#252"])).runs.length, 3, "and it can join again");
});

test("1234: with the label on, the PRs under it read as queued too, and the line outlives a rewritten head", async t => {
  let nodes = threeNodes([checksOn([MINE]), checksOn([MINE]), { ...checksOn([MINE]), labels: { nodes: [{ name: "merge" }] } }]);
  const { box: b } = await pageBox(t, () => nodes);
  const first = buildInbox({ ...await b.read({ wait: true }), now: NOW } as never);
  assert.deepEqual([250, 251, 252].map(n => [at(first, n).section, at(first, n).word.text]), Array(3).fill(["merging", "Queued, 3rd in line"]));
  nodes = threeNodes([{ headRefOid: "new" }, checksOn([MINE]), { ...checksOn([MINE]), labels: { nodes: [{ name: "merge" }] } }]);
  b.queueChanged();
  const next = buildInbox({ ...await b.read({ fresh: true, wait: true } as never), now: NOW } as never);
  assert.equal(at(next, 250).pr.headSha, "new");
  assert.equal(at(next, 250).word.text, "Queued, 3rd in line");
});

test("1234: a blocked, approved PR with nothing to say why asks about its repository once, behind the page", async t => {
  const { box: b, wanted } = await pageBox(t, () => [pageNode(280)], { labelQueues: { known: () => null, want: r => { wanted2.push(r); } } }); const wanted2: string[] = [];
  const v = await b.read({ wait: true });
  assert.deepEqual([...new Set(wanted2)], ["example/app"]); assert.deepEqual(wanted, []);
  assert.equal(v.prs[0]!.mergeable, "blocked", "until it is known, the row is as GitHub says");
});

test("1234.3: an agent never adds the merge label where a person merges; it may in a No review repository; a person always may", async t => {
  let may = false;
  const { box: b, acts } = await pageBox(t, () => threeNodes(), { agentMayMerge: () => may });
  for (const action of ["merge", "auto_merge", "fast_track"] as const) {
    const plan = await b.plan(action, ["example/app#252"], undefined, "agent");
    assert.deepEqual(plan.runs, [], action);
  }
  const out = await b.batch("merge", ["example/app#252"], undefined, { by: "agent" });
  assert.deepEqual(acts, []); assert.match(out.refused[0]!.why, /the developer merges here/);
  may = true; await b.batch("merge", ["example/app#252"], undefined, { by: "agent" }); assert.equal(acts.length, 1);
  await b.batch("dequeue", ["example/app#252"]);
  may = false; await b.batch("merge", ["example/app#252"]); assert.deepEqual((acts as { action: string }[]).map(a => a.action), ["merge", "dequeue", "merge"]);
});

test("1234.3: only the repository's No review setting lets an agent add it, never the agent's own word", async () => {
  const { mayLabel } = await import("../shared/pr-workflow");
  const { reviewRules } = await import("../shared/pr-workflow"); const saved = { ...reviewRules() };
  try {
    assert.equal(mayLabel({ repo: "example/app" }), false);
    assert.equal(mayLabel({ repo: "example/app", agentMerges: true }), false, "register_pr agentMerges alone doesn't unlock the label");
    setReviewRules({ repos: { "example/app": "none" } });
    assert.equal(mayLabel({ repo: "example/app" }), true);
    assert.equal(mayLabel({ repo: "example/app", agentMerges: false }), false, "handed back");
  } finally { setReviewRules(saved); }
});

test("1234.3: the merge tool plans a label queue's PR as blocked for an agent, and the panel's own plan as it is", async t => {
  const w = await tracking(t, three());
  const agent = new AgentActions({ store: w.store, prActions: w.actions, engine: {}, inbox: { list: async () => ({ enabled: true, rows: [] }), act: async () => ({ results: [] }), noteAction: async () => {} }, now: () => Date.now() } as never);
  const plan = await agent.run("some-agent", "merge", { pr: "example/app#252" }) as { planId: string | null; blockers: string[] };
  assert.equal(plan.planId, null); assert.match(plan.blockers.join(), /the developer merges here/);
  assert.deepEqual(w.calls, []);
});

test("1234.3: held at the write too, where the page's row didn't know the queue yet", async t => {
  let queue: RepoQueue | null = null; const f = fake(three()); const w = await tracking(t, three(), f);
  const { box: b } = await pageBox(t, () => threeNodes().map(n => ({ ...n, mergeStateStatus: "CLEAN" })), { agentMayMerge: () => false, labelQueues: { known: () => queue, want: () => undefined },
    act: async (action, _chain, heads, _w, logins, base, by) => w.actions.inboxAct(action, three(), heads, logins, base, by) });
  await b.read({ wait: true }); queue = LQ; b.queueChanged();
  const out = await b.batch("merge", ["example/app#252"], undefined, { by: "agent" });
  assert.deepEqual([...new Set(out.results.map(r => r.state))], ["failed"]); assert.match(out.results.at(-1)!.result, /the developer merges here/); assert.deepEqual(f.calls, []);
  // The workspace's own plan, confirmed by an agent; the developer's click goes through.
  const plan = await w.actions.prepare("ws-1", "example/app#252", "merge").catch(async () => w.actions.prepare((await w.store.snapshot()).workspaces[0]!.id, "example/app#252", "merge"));
  const held = await w.actions.confirm(plan.id, "downstack", "agent"); assert.equal(held.state, "failed"); assert.match(held.result, /the developer merges here/); assert.deepEqual(f.calls, []);
  assert.equal((await b.batch("merge", ["example/app#252"])).results.at(-1)!.state, "submitted"); assert.deepEqual(f.calls, ["+merge #252"]);
  const q2 = { queue: { ...LQ, fast: "merge-first" } }; const jump = three([q2, q2, q2]); const g = fake(jump);
  const first = await new PrActions(w.store, g.github as never, g.graphite as never, { close() {} } as never).inboxAct("fast_track", jump, {}, undefined, undefined, "agent");
  assert.equal(first.state, "failed"); assert.match(first.result, /the developer merges here/); assert.deepEqual(g.calls, [], "its fast-track is the same merge");
});

test("1234: Undo clears what the join said on the PRs under it; a queued row shows the queue's line", async t => {
  const { box: b } = await pageBox(t, () => threeNodes());
  await b.read({ wait: true }); await b.batch("merge", ["example/app#252"]);
  assert.deepEqual(Object.keys((await b.read()).outcomes).sort(), [250, 251, 252].map(n => `example/app#${n}`));
  await b.batch("dequeue", ["example/app#252"]);
  assert.deepEqual(Object.entries((await b.read()).outcomes).map(([k, o]) => [k, o.action]), [["example/app#252", "dequeue"]]);
  const done = { action: "merge" as const, phase: "done" as const, queued: true };
  const queued = box([inboxPr(282, { labels: ["merge"], queueCheck: { title: "Testing in batch 12", url: null } }), inboxPr(283)]);
  assert.equal(outcomeOver(done, at(queued, 282)), true); assert.equal(at(queued, 282).word.text, "Testing in batch 12");
  assert.equal(outcomeOver(done, at(queued, 283)), false, "not read as queued yet: it still says what the click did");
  assert.equal(outcomeOver({ action: "merge", phase: "running" }, at(queued, 282)), false); assert.equal(outcomeOver({ action: "dequeue", phase: "done" }, at(queued, 282)), false);
});

// ── A landing starts nothing ─────────────────────────────────────────────────

const readBack = (nodes: Record<number, Node>) => checkedApi({ async graphql(_r: string, query: string) {
  const repository: Node = { defaultBranchRef: { name: "main", branchProtectionRule: null, rules: { pageInfo: { hasNextPage: false }, nodes: [{ type: "UPDATE", repositoryRuleset: { enforcement: "ACTIVE" } }] } }, viewerPermission: "WRITE" };
  for (const [, alias, n] of query.matchAll(/(p\d+):pullRequest\(number:(\d+)\)/g)) repository[alias!] = nodes[Number(n)];
  return { data: { rateLimit: { cost: 1, remaining: 4000, resetAt: "2030-01-01T00:00:00Z" }, repository } };
}, async rest() { return []; } });
const known = (q: RepoQueue | null) => ({ known: () => q, detect: async () => q, forget() {} });

test("1234.2: a landing's new base and head start nothing: no restack, no conflict, no verdict, until it reads merged", async () => {
  const nodes: Record<number, Node> = { 250: full([MINE], { number: 250, headRefName: "b250", headRefOid: "h250", labels: { nodes: [] } }), 251: full([MINE], { number: 251, headRefName: "b251", headRefOid: "h251", baseRefName: "b250", labels: { nodes: [{ name: "merge" }] } }) };
  let now = NOW;
  const github = new Github(undefined, undefined, undefined, readBack(nodes) as never, () => now); github.labelQueues = known(LQ); github.workflow = async () => "github";
  let prs = [{ ...tracked(250), snapshot: null }, { ...tracked(251, {}, 250), snapshot: null }] as Pr[];
  const read = async () => { const seen = await github.observe(prs); prs = prs.map(p => ({ ...p, snapshot: seen.get(p.key)!.snapshot })); };
  await read();
  assert.equal(prs[0]!.snapshot!.queueAbove, 251); assert.deepEqual(prs.map(p => prQueueState(p, now)?.state), ["queued", "queued"]);
  assert.equal(prs[0]!.snapshot!.queueCheck?.title, "Queued, 3rd in line");
  // The lower one merged; the queue moved the upper one's base onto main and rewrote its head. It has no check yet.
  now += 15_000;
  nodes[250] = { ...nodes[250], state: "MERGED", mergedAt: new Date(now).toISOString() };
  nodes[251] = full([], { number: 251, headRefName: "b251", headRefOid: "landing", baseRefName: "main", mergeable: "CONFLICTING", labels: { nodes: [{ name: "merge" }] } });
  await read();
  const upper = prs[1]!;
  assert.equal(landing(upper.snapshot, now), true);
  assert.equal(upper.snapshot!.queueCheck?.title, "Queued, 3rd in line", "the last line stays while the new head has none");
  assert.equal(repairable(upper, now), false);
  assert.deepEqual(tasksFor(workspace({ prs }), now).filter(t => t.kind !== "completion"), []);
  const watch = { id: "w", agentId: "a", workspaceId: "ws", prKey: upper.key, url: "", createdAt: new Date(NOW - 5e3).toISOString(), until: new Date(NOW + H).toISOString(), answering: false, runningHead: null };
  assert.equal(watchVerdict(watch, upper as never, now, null).fire, null);
  // Landed.
  now += 5_000; nodes[251] = { ...nodes[251], state: "MERGED", mergedAt: new Date(now).toISOString() };
  await read();
  assert.equal(watchVerdict(watch, prs[1] as never, now, null).fire?.kind, "merged");
});

test("1234.2: after two minutes without landing it is an ordinary PR again, and a queued one is never restacked", async () => {
  const at0 = new Date(NOW).toISOString();
  const stuck = tracked(251, { conflict: true, queueMovedAt: at0 }, 250);
  assert.equal(repairable(stuck, NOW + QUEUE_LANDING_MS - 1), false);
  assert.equal(repairable(stuck, NOW + QUEUE_LANDING_MS), true);
  assert.equal(landing({ state: "MERGED", queueMovedAt: at0 }, NOW), false);
  const merged = tracked(250, { state: "MERGED" });
  assert.equal(mergedParent({ prs: [merged] }, tracked(251, { labels: ["merge"] }, 250)), undefined);
  assert.equal(mergedParent({ prs: [merged] }, tracked(251, { queueAbove: 252 }, 250)), undefined);
  assert.equal(mergedParent({ prs: [merged] }, tracked(251, {}, 250))?.number, 250, "out of the queue: restacked as before");
});

test("1234.2: a push to a PR in no queue is never taken for a landing", async () => {
  const nodes: Record<number, Node> = { 1: full([run("test", "COMPLETED", "SUCCESS")], { labels: { nodes: [] } }) };
  const github = new Github(undefined, undefined, undefined, readBack(nodes) as never, () => NOW); github.labelQueues = known(LQ); github.workflow = async () => "github";
  const before = tracked(1, { head: "old" });
  assert.equal((await github.observe([before])).get(before.key)!.snapshot!.queueMovedAt, undefined);
});

test("1234: a repository people push to costs no detection, and a queue known from before is forgotten", async () => {
  const api: Node = readBack({ 1: full([]) }); const inner = api.graphql;
  api.graphql = checkedGraphql(async (r: string, q: string, v: Record<string, unknown>) => { const out = await inner(r, q, v); out.data.repository.defaultBranchRef.rules.nodes = []; return out; });
  const github = new Github(undefined, undefined, undefined, api as never, () => NOW); github.workflow = async () => "github"; const asked: string[] = [];
  github.labelQueues = { known: () => LQ, detect: async () => { asked.push("detect"); return LQ; }, forget: () => { asked.push("forget"); } };
  const p = pr({ snapshot: null });
  assert.equal((await github.observe([p])).get(p.key)!.snapshot!.queue?.kind, "none");
  assert.deepEqual(asked, ["forget"]);
  await until(() => true, "nothing left");
});

// ── When the queue needs a person, and its fast-track (part 2) ───────────────

const LQ2: RepoQueue = { kind: "label", label: "merge", check: "acme-queue", needsYou: "merge-blocked", fast: "merge-first", from: "setting" };
const STUCK_ON = { queue: LQ2, labels: ["merge", "merge-blocked"], queueCheck: { title: "Tests failed in batch 12", url: "https://queue.example.com/12" } };
const NEXT = "Fix the failing test and push; it is tried again.";

test("1235: the other two labels come only from the setting, and are each their own", () => {
  assert.deepEqual(resolveQueue({ setting: { kind: "label", label: "merge", check: "acme-queue", needsYou: "merge-blocked", fast: "merge-first" }, graphite: false }), LQ2);
  const said = [{ name: "merge", description: "Merges the PR" }, { name: "merge-blocked", description: "The merge queue needs a person" }, { name: "merge-first", description: "Jumps to the front of the merge queue" }, { name: "docs" }];
  assert.deepEqual(likelyOthers(said), { needsYou: ["merge-blocked"], fast: ["merge-first"] });
  const found = detectQueue(repo({ landed: singles(SURE_STACKS), labels: said }));
  assert.deepEqual(found.queue, LQ, "found: suggested in Settings, never used");
  assert.deepEqual(found.others, { needsYou: ["merge-blocked"], fast: ["merge-first"] });
});

test("1235: a PR its queue can't land comes back to the developer, in red, with the queue's next step", () => {
  const p = inboxPr(280, { ...STUCK_ON, queueNext: NEXT }); const r = at(box([p]), 280);
  assert.equal(r.section, "returned");
  assert.deepEqual(r.word, { text: "Tests failed in batch 12", tone: "danger", queue: true, url: "https://queue.example.com/12" });
  assert.equal(r.next, NEXT);
  assert.deepEqual(mergeState(r), { text: "Tests failed in batch 12", tone: "danger" });
  assert.ok(!statusGlyphs(p).some(g => g.words === "Can merge"), "never Can merge beside it");
  assert.match(sendWords(r), /Tests failed in batch 12\. Fix the failing test/);
  assert.equal(at(box([{ ...p, queueFixing: true }]), 280).section, "merging", "its agent is on it");
  assert.equal(at(box([{ ...p, labels: ["merge-blocked"] }]), 280).section, "ready", "out of the queue: the label alone asks nothing");
  assert.equal(at(box([{ ...p, labels: ["merge"] }]), 280).section, "merging", "gone when the label comes off");
  assert.equal(at(box([{ ...p, queue: LQ }]), 280).section, "merging", "a label the developer didn't name means nothing");
  const waits = at(box([inboxPr(281, { queue: LQ2, labels: ["merge"], decision: "required", queueCheck: { title: "Waiting: needs approval", url: null } })]), 281);
  assert.equal(waits.section, "merging", "waiting for an approval never asks");
});

test("1235: the next step is the summary's first plain line", () => {
  assert.equal(nextStepOf("## Next\n\n**Fix** the [failing test](https://x.example.com) and push.\n\nMore."), "Fix the failing test and push.");
  assert.equal(nextStepOf("| a | b |\n|---|---|\n- Rebase onto `main`"), "Rebase onto main");
  // A line that is only links is the queue's way to its own page, not what to do.
  const link = "[Follow #28 on Ferryline](https://ferryline.example.com/q/28)";
  for (const only of [link, `**${link}**`, `- ${link} · [Docs](https://ferryline.example.com/docs).`, `[![Ferryline badge](https://x.example.com/a.svg)](https://ferryline.example.com)`, '<a href="https://ferryline.example.com/q/28">Follow it on Ferryline</a>', "https://ferryline.example.com/q/28", "<https://ferryline.example.com/q/28>"]) {
    assert.equal(nextStepOf(`${only}\n\nRebase onto main, then add the label again.`), "Rebase onto main, then add the label again.", only);
    assert.equal(nextStepOf(only), null, only);
  }
  assert.equal(nextStepOf("See [the failing test](https://x.example.com)"), "See the failing test", "words around a link stay a line");
  assert.equal(nextStepOf("![".repeat(2000)), null, "a summary of open brackets is read to its end");
  assert.equal(nextStepOf(""), null); assert.equal(nextStepOf(null), null);
  assert.ok(nextStepOf("word ".repeat(200))!.length <= 300);
});

test("1235: the next step is read once per line, for a stuck PR only", async () => {
  let calls = 0; const seen: string[] = [];
  const q = new QueueNext(checkedApi({ graphql: async () => { calls++; return { data: { repository: { pullRequest: { commits: { nodes: [{ commit: { checkSuites: { nodes: [{ checkRuns: { nodes: [{ summary: NEXT, startedAt: "2026-03-01T00:00:00Z" }] } }] } } }] } } } } }; } }) as never);
  q.onChanged = r => { seen.push(r); };
  const ask = (labels: string[]) => { const s = tracked(280, { ...STUCK_ON, labels }).snapshot!; return q.of({ repo: "example/app", number: 280, head: s.head, queue: s.queue, state: prQueueState({ snapshot: s }) }); };
  assert.equal(ask(["merge"]), null); assert.equal(calls, 0, "not stuck: no read");
  assert.equal(ask(STUCK_ON.labels), null); assert.equal(ask(STUCK_ON.labels), null);
  await until(() => seen.length === 1);
  assert.equal(ask(STUCK_ON.labels), NEXT); assert.equal(calls, 1);
});

test("1235: its agent gets one fix, in the queue's words; the same problem after it is the developer's", () => {
  let now = NOW; const engine = new Engine(null as never, null as never, null as never, () => now);
  const on = (o: Partial<Snapshot> = {}) => tracked(280, { ...STUCK_ON, queueNext: NEXT, observedAt: new Date(now).toISOString(), ...o });
  const w = workspace({ enable_auto_sends: true, prs: [on()] });
  engine.settleTasks(w);
  const first = w.batches[0]!; const t = first.tasks[0]!;
  assert.deepEqual([first.tasks.length, t.key, t.kind], [1, "queue:example/app#280", "checks"]);
  assert.match(t.title, /its merge queue says "Tests failed in batch 12" and "Fix the failing test/);
  assert.equal(queueFixing(w, "example/app#280", now), true);
  // Sent and answered; the push moved the head and the label is still on: the queue gets its time.
  Object.assign(first, { state: "completed", sentAt: new Date(now).toISOString(), settledAt: new Date(now + 2_000).toISOString(), result: "Pushed a fix" });
  now += 60_000; w.prs = [on({ head: "h281" })]; engine.settleTasks(w);
  assert.equal(w.batches.length, 1, "nothing sent again"); assert.deepEqual(w.heldTasks ?? [], []);
  assert.equal(queueFixing(w, "example/app#280", now), true);
  // The queue tried again and put its label on once more, in another batch: the same problem.
  now += 60_000; w.prs = [on({ head: "h281", queueCheck: { title: "Tests failed in batch 15", url: null }, queueEvents: [{ kind: "labeled", at: new Date(now - 2_000).toISOString(), label: "merge-blocked", bot: true }] })];
  engine.settleTasks(w);
  assert.deepEqual(w.heldTasks?.map(h => [h.task.key, h.held]), [["queue:example/app#280", "capped"]]);
  assert.equal(queueFixing(w, "example/app#280", now), false);
  const asks = needsYou(w, now).filter(i => i.kind === "capped");
  assert.equal(asks.length, 1); assert.equal(asks[0]!.title, "The merge queue still can't merge #280");
  assert.match(asks[0]!.detail, /^Tests failed in batch 15\. Fix the failing test and push; it is tried again\. The agent tried once\.$/);
  // Another problem, its label put on after the answer, is new work for the agent; the label off ends all of it.
  w.prs = [on({ head: "h281", queueCheck: { title: "Conflicts with main", url: null }, queueEvents: [{ kind: "labeled", at: new Date(now - 1_000).toISOString(), label: "merge-blocked", bot: true }] })]; engine.settleTasks(w);
  assert.equal(w.batches.at(-1)!.state, "pending"); assert.equal(needsYou(w, now).filter(i => i.kind === "capped").length, 0);
  w.prs = [on({ labels: ["merge"] })]; engine.settleTasks(w);
  assert.equal(w.batches.at(-1)!.state, "cancelled"); assert.deepEqual(w.heldTasks, []);
  // The queue never tried again: after its time, the developer's too.
  w.prs = [on({ head: "h281" })]; now = NOW + 2_000 + QUEUE_RETRY_MS; engine.settleTasks(w);
  assert.equal((w.heldTasks as { held: string }[] | undefined)?.[0]?.held, "capped");
});

test("1235: a label that never came off is the same problem, whatever the queue's line says by then", () => {
  const lines: [string, Partial<Snapshot>, RegExp][] = [
    ["no check on the new head yet", { queueCheck: undefined, queueNext: undefined }, /^The agent tried once/],
    ["testing it again", { queueCheck: { title: "Testing in batch 14", url: null }, queueNext: undefined }, /^Testing in batch 14\. The agent/],
    ["queued again", { queueCheck: { title: "Queued, 2nd in line", url: null }, queueNext: undefined }, /^Queued, 2nd in line\. The agent/],
  ];
  for (const [what, line, item] of lines) {
    let now = NOW; const engine = new Engine(null as never, null as never, null as never, () => now);
    // The label went on before the repair went out: that event is the same problem, never another.
    const put = { kind: "labeled" as const, at: new Date(NOW - 60_000).toISOString(), label: "merge-blocked", bot: true };
    const on = (o: Partial<Snapshot> = {}) => tracked(280, { ...STUCK_ON, queueNext: NEXT, queueEvents: [put], observedAt: new Date(now).toISOString(), ...o });
    const w = workspace({ enable_auto_sends: true, prs: [on()] }); engine.settleTasks(w); const first = w.batches[0]!;
    // It pushed and hasn't answered yet: the line moves, nothing else goes out.
    Object.assign(first, { state: "sent", sentAt: new Date(now).toISOString() });
    now += 10_000; w.prs = [on({ head: "h281", ...line })]; engine.settleTasks(w); assert.equal(w.batches.length, 1, `${what}, while it works`);
    Object.assign(first, { state: "completed", settledAt: new Date(now).toISOString(), result: "Pushed a fix" }); const answered = now;
    now += 20_000; w.prs = [on({ head: "h281", ...line })]; engine.settleTasks(w);
    assert.equal(w.batches.length, 1, what); assert.deepEqual(w.heldTasks ?? [], [], what); assert.equal(queueFixing(w, "example/app#280", now), true, what);
    now = answered + QUEUE_RETRY_MS; w.prs = [on({ head: "h281", ...line })]; engine.settleTasks(w);
    assert.equal(w.batches.length, 1, what); assert.deepEqual(w.heldTasks?.map(h => [h.task.key, h.held]), [["queue:example/app#280", "capped"]], what);
    const asks = needsYou(w, now).filter(i => i.kind === "capped"); assert.equal(asks.length, 1, what);
    assert.match(asks[0]!.detail, item); assert.match(asks[0]!.detail, /tried once, and the queue's label merge-blocked is still on\.$/, what);
  }
});

test("1235: the message ends each sentence once", () => {
  const title = (o: Partial<Snapshot>) => tasksFor(workspace({ prs: [tracked(280, { ...STUCK_ON, ...o })] }), NOW)[0]!.title;
  assert.match(title({ queueNext: NEXT }), /it is tried again\." Push the fix;/); assert.match(title({}), /says "Tests failed in batch 12"\. Push the fix;/);
  assert.match(title({ queueCheck: undefined }), /says it needs someone\. Push the fix;/);
});

test("1235: one label never means two things, from Settings or an agent", () => {
  const ok = (o: object) => mergeQueueSettingSchema.safeParse({ kind: "label", label: "merge", ...o }).success;
  assert.ok(ok({})); assert.ok(ok({ needsYou: "merge-blocked", fast: "merge-first" }));
  for (const o of [{ needsYou: "merge" }, { fast: "Merge" }, { needsYou: "help", fast: "help" }]) assert.equal(ok(o), false, JSON.stringify(o));
  assert.deepEqual(labelClashes(["merge", " Help", "help "]), ["help"]); assert.deepEqual(labelClashes(["merge", "", undefined]), []);
});

test("1235: waiting for an approval, or with no second label set, sends nothing", () => {
  assert.deepEqual(tasksFor(workspace({ prs: [tracked(281, { queue: LQ2, labels: ["merge"], reviewDecision: "REVIEW_REQUIRED", queueCheck: { title: "Waiting: needs approval", url: null } })] }), NOW), []);
  assert.deepEqual(tasksFor(workspace({ prs: [tracked(281, { ...STUCK_ON, queue: LQ })] }), NOW), []);
});

test("1235.2: Fast-track adds both labels to the top PR at once, and leaving takes both off", async () => {
  const q2 = { queue: LQ2 }; const prs = three([q2, q2, q2]); const calls: string[] = []; const f = fake(prs);
  f.github.queueLabel = async (p: Pr, l: string, add: boolean, also: readonly string[] = []) => { calls.push(`${add ? "+" : "-"}${[l, ...also].join("+")} #${p.number}`); };
  const actions = (g = f) => new PrActions(null as never, g.github as never, g.graphite as never, { close() {} } as never);
  const out = await actions().inboxAct("fast_track", prs, {});
  assert.deepEqual([out.state, out.merge], ["submitted", "queued"], out.result); assert.deepEqual(calls, ["+merge+merge-first #252"]);
  const queued = three([{ ...q2, queueAbove: 252 }, { ...q2, queueAbove: 252 }, { ...q2, labels: ["merge", "merge-first"] }]); const g = fake(queued); g.github.queueLabel = f.github.queueLabel;
  assert.equal((await actions(g).inboxAct("dequeue", [queued[2]!], {})).state, "submitted");
  assert.deepEqual(calls.slice(1), ["-merge-first #252", "-merge #252"]);
  // Its fast-track can't come off: the PR is still in the queue, so a second Remove finishes.
  const half = fake(queued); let down = true; const tried: string[] = [];
  half.github.queueLabel = async (_p: Pr, l: string) => { tried.push(l); if (down && l === "merge-first") throw new Error("HTTP 502"); };
  assert.equal((await actions(half).inboxAct("dequeue", [queued[2]!], {})).state, "failed"); assert.deepEqual(tried, ["merge-first"], "the queue's label stays on");
  down = false; assert.equal((await actions(half).inboxAct("dequeue", [queued[2]!], {})).state, "submitted"); assert.deepEqual(tried, ["merge-first", "merge-first", "merge"]);
  const low = await actions(g).inboxAct("fast_track", [queued[0]!], {});
  assert.equal(low.state, "failed"); assert.match(low.result, /Fast-track #252 instead/);
  const none = three(); const h = fake(none); h.github.queueLabel = f.github.queueLabel;
  assert.equal((await actions(h).inboxAct("fast_track", none, {})).state, "failed", "no fast-track label set"); assert.equal(calls.length, 3);
});

test("1235.2: the row offers Fast-track only where the setting names its label, ready or already queued", () => {
  const q2 = { queue: LQ2 }; const why = (prs: InboxPr[], n: number) => refuseWhy("fast_track", at(box(prs), n));
  assert.equal(why(stackOf3([q2, q2, q2]), 252), null);
  assert.equal(why(stackOf3(), 252), "its merge queue has no fast-track");
  assert.equal(why([inboxPr(282, { ...q2, labels: ["merge"] })], 282), null, "already queued");
  assert.equal(why([inboxPr(282, { ...q2, labels: ["merge", "merge-first"] })], 282), "already fast-tracked");
  assert.equal(why([inboxPr(282, { ...q2, decision: "required" })], 282), "not ready");
  assert.equal(why(stackOf3([{ ...q2, queueAbove: 252 }, { ...q2, queueAbove: 252 }, { ...q2, labels: ["merge"] }]), 250), "in the queue with #252");
});

test("1235.2: Fast-track from the page takes the whole stack, and one Undo takes it out; an agent can't where a person merges", async t => {
  const { box: b, acts } = await pageBox(t, () => threeNodes(), { labelQueues: { known: () => LQ2, want: () => undefined }, queueFor: () => LQ2, agentMayMerge: () => false,
    act: async (action, chain) => { acts.push({ action, chain: chain.map(p => p.number) }); return { state: "submitted", result: "ok", merge: "queued" }; } });
  assert.deepEqual((await b.batch("fast_track", ["example/app#252"], undefined, { by: "agent" })).results, []); assert.deepEqual(acts, []);
  const out = await b.batch("fast_track", ["example/app#252"]);
  assert.deepEqual(acts, [{ action: "fast_track", chain: [250, 251, 252] }]);
  assert.deepEqual(undoToast("fast_track", out.results), { message: "Fast-tracked 3 PRs", runs: [{ action: "dequeue", keys: ["example/app#252"] }] });
  assert.deepEqual((await b.batch("dequeue", ["example/app#252"])).refused, []);
});

test("1234: the queue's check past the pane's page of checks is still not one of the PR's", () => {
  const node = (labels: string[]) => ({ labels: { nodes: labels.map(name => ({ name })) }, commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 61, nodes: [run("test", "COMPLETED", "SUCCESS")] } } } }] } });
  assert.equal(factsOf(node(["merge"]), LQ).checksTotal, 60); assert.equal(factsOf(node([]), LQ).checksTotal, 61);
});

// ── The narrow read, and the agents' waits ───────────────────────────────────

const queuedRow = (n: number, o: Partial<QueuedPr> = {}): QueuedPr => ({ repo: "example/app", number: n, head: `h${n}`, base: "main", labels: ["merge"], queue: LQ, state: { state: "queued", position: null }, ...o });
const narrow = (n: number, title: string | null, o: Node = {}): Node => ({ state: "OPEN", headRefOid: `h${n}`, baseRefName: "main", labels: { nodes: [{ name: "merge" }] },
  commits: { nodes: [{ commit: { oid: `h${n}`, checkSuites: { nodes: title ? [{ checkRuns: { nodes: [run("acme-queue", "IN_PROGRESS", null, { title, detailsUrl: "https://queue.example.com/3" })] } }] : [] }, status: null } }] }, ...o });
function reads(rows: () => QueuedPr[], answer: (n: number) => Node, o: { waited?: string[]; resting?: boolean } = {}) {
  let now = NOW; const queries: string[] = []; const moved: [string[], boolean][] = [];
  const api = checkedApi({ graphql: async (_r: string, query: string) => {
    queries.push(query); const repository: Node = {};
    for (const [, alias, n] of query.matchAll(/(p\d+):pullRequest\(number:(\d+)\)/g)) repository[alias!] = answer(Number(n));
    return { data: { rateLimit: { cost: 1, remaining: 4000, limit: 5000, resetAt: "2030-01-01T00:00:00Z" }, r0: repository } };
  } });
  const q = new QueueReads(api as never, { tracked: async () => rows(), waited: () => new Map((o.waited ?? []).map(k => [k, NOW])), resting: () => !!o.resting, spent: () => undefined }, () => now);
  q.onMoved = (keys, left) => { moved.push([keys, left]); };
  return { q, queries, moved, step: (ms: number) => { now += ms; } };
}

test("1239: one read for every queued PR; none for an empty queue or a low budget", async () => {
  const none = reads(() => [queuedRow(1, { state: null }), queuedRow(2, { queue: OTHER })], n => narrow(n, null));
  await none.q.tick(); await none.q.looked([]); assert.equal(none.queries.length, 0, "nothing queued: no read");
  const low = reads(() => [queuedRow(1)], n => narrow(n, null), { resting: true });
  await low.q.tick(); assert.equal(low.queries.length, 0);
  const r = reads(() => [queuedRow(1), queuedRow(2)], n => narrow(n, "Testing in batch 12"));
  await r.q.tick(); assert.equal(r.queries.length, 1, "two PRs, one query");
  assert.equal(r.q.of("example/app", 2, NOW - 1)?.check?.title, "Testing in batch 12");
  assert.equal(r.q.of("example/app", 2, NOW), null, "a full read as new says more");
  assert.deepEqual(r.moved, [], "a new line alone reads nothing in full");
});

test("1239: every 30 s when nobody looks, 15 s when an agent waits or the page is open, never both", async () => {
  const count = async (o: { waited?: string[]; page?: boolean }) => {
    const r = reads(() => [queuedRow(1)], n => narrow(n, "Queued"), o);
    // Four minutes of engine ticks, the page's own reads 7 s after each.
    for (let i = 0; i < 16; i++) { await r.q.tick(); r.step(7_000); if (o.page) await r.q.looked([queuedRow(1), queuedRow(5)]); r.step(8_000); }
    return r.queries.length;
  };
  assert.equal(await count({}), 8);
  assert.equal(await count({ waited: ["example/app#1"] }), 16);
  assert.equal(await count({ waited: ["example/app#9"] }), 8, "a wait on a PR in no queue changes nothing");
  const page = await count({ page: true });
  assert.ok(page <= 17, `the page's reads carry the engine's: ${page}`);
  assert.equal(await count({ page: true, waited: ["example/app#1"] }), page);
});

test("1239: a PR that lands, leaves or moves is read in full; one Follow-up just labelled keeps its own state", async () => {
  let answer = (n: number): Node => narrow(n, "Merged", { state: "MERGED" });
  const r = reads(() => [queuedRow(1)], n => answer(n));
  await r.q.tick(); assert.deepEqual(r.moved.pop(), [["example/app#1"], true]);
  answer = n => narrow(n, "Queued", { labels: { nodes: [] } }); r.step(30_000);
  await r.q.tick(); assert.deepEqual(r.moved.pop(), [["example/app#1"], true]);
  answer = n => narrow(n, "Merging", { headRefOid: "h9" }); r.step(30_000);
  await r.q.tick(); assert.deepEqual(r.moved.pop(), [["example/app#1"], false]);
  // The label went on while a read was on its way: that answer is from before.
  answer = n => { r.q.forget(`example/app#${n}`); return narrow(n, "Queued", { labels: { nodes: [] } }); }; r.step(30_000);
  await r.q.tick(); assert.equal(r.q.of("example/app", 1, 0), null); assert.equal(r.moved.length, 0);
});

test("1239: a read asked while Follow-up's own label write runs is dropped, whichever way the label goes", async () => {
  for (const add of [false, true]) {
    let now = NOW; let release!: () => void; const gate = new Promise<void>(r => { release = r; }); let onHub = add ? [] : ["merge"];
    const q = new QueueReads(checkedApi({ graphql: async () => { const l = [...onHub]; return { data: { r0: { p1: narrow(1, "Queued", { labels: { nodes: l.map(name => ({ name })) } }) } } }; } }) as never,
      { tracked: async () => [queuedRow(1)], waited: () => new Map(), resting: () => false, spent: () => undefined }, () => now);
    const gh = new Github(async () => { await gate; onHub = add ? ["merge"] : []; return ""; }, undefined, undefined, checkedApi({ async graphql() { return {}; }, async rest() { return {}; } }) as never, () => now); gh.queueReads = q;
    let writing!: () => void; const begun = new Promise<void>(r => { writing = r; }); const forget = q.forget.bind(q); q.forget = key => { forget(key); writing(); };
    const write = gh.queueLabel(tracked(1), "merge", add); await begun;
    now += 300; await q.tick(); now += 300; release(); await write; now += 1_000;
    assert.equal(q.of("example/app", 1, NOW), null, `add ${add}: the answer from during the write is gone`);
    await q.tick(); assert.deepEqual(q.of("example/app", 1, NOW)?.labels, onHub);
  }
});

test("1239: an engine pass never waits long on a GitHub that doesn't answer", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const q = new QueueReads(checkedApi({ graphql: () => new Promise(() => undefined) }) as never, { tracked: async () => [queuedRow(1)], waited: () => new Map(), resting: () => false, spent: () => undefined });
  let done = false; const pass = q.tick().then(() => { done = true; });
  for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
  t.mock.timers.tick(LOOK_WAIT_MS - 1); await new Promise(r => setImmediate(r)); assert.equal(done, false);
  t.mock.timers.tick(1); await pass; assert.equal(done, true);
});

test("1239: an open page's row of an older head is searched again, once per head", async () => {
  let head = "h5"; const r = reads(() => [], n => narrow(n, "Testing", { headRefOid: head }));
  await r.q.looked([queuedRow(5)]); assert.deepEqual(r.moved, []);
  head = "h6"; r.step(15_000); await r.q.looked([queuedRow(5)]); assert.deepEqual(r.moved.pop(), [["example/app#5"], true]);
  r.step(15_000); await r.q.looked([queuedRow(5)]); assert.deepEqual(r.moved.pop(), [["example/app#5"], false], "the search still has the old head: not asked in a loop");
  r.step(15_000); await r.q.looked([queuedRow(5, { head: "h6" })]); assert.deepEqual(r.moved, []);
  // The tracked read already has the new head; the page's row doesn't.
  const both = reads(() => [queuedRow(5, { head: "h6" })], n => narrow(n, "Testing", { headRefOid: "h6" }));
  await both.q.looked([queuedRow(5)]); assert.deepEqual(both.moved, [[["example/app#5"], true]]);
});

test("1239: its answer is laid over the older read, only for the same head and base", () => {
  const read = { at: NOW, open: true, head: "h1", base: "main", labels: ["merge", "merge-blocked"], check: { title: "Tests failed in batch 12", url: null } };
  const row = { labels: ["merge"], queueCheck: { title: "Testing in batch 12", url: null } };
  assert.deepEqual(withQueueRead(row, { head: "h1", base: "main" }, read), { labels: ["merge", "merge-blocked"], queueCheck: { title: "Tests failed in batch 12", url: null } });
  assert.equal(withQueueRead(row, { head: "h0", base: "main" }, read), row);
  assert.deepEqual(withQueueRead(row, { head: "h1", base: "main" }, { ...read, check: null }).queueCheck, row.queueCheck, "no check yet: its last line stays");
  assert.equal(withQueueRead(row, { head: "h1", base: "main" }, null), row);
});

test("1239: the tracked PR's next observation shows the new line without a full read, and a landing reads in full", async () => {
  const nodes: Record<number, Node> = { 1: full([MINE]) }; const github = new Github(undefined, undefined, undefined, readBack(nodes) as never, () => NOW); github.labelQueues = known(LQ); github.workflow = async () => "github";
  const p = pr({ key: "example/app#1", number: 1, snapshot: null }); let read: ReturnType<QueueReads["of"]> = null;
  github.queueReads = { of: () => read, forget() {} };
  p.snapshot = (await github.observe([p])).get(p.key)!.snapshot; assert.equal(p.snapshot!.queueCheck?.title, "Queued, 3rd in line");
  const full0 = github.stats.graphql;
  read = { at: NOW + 1, open: true, head: "h1", base: "main", labels: ["merge"], check: { title: "Testing in batch 12", url: null } };
  const next = (await github.observe([p], { background: true })).get(p.key)!.snapshot!;
  assert.equal(next.queueCheck?.title, "Testing in batch 12"); assert.equal(github.stats.graphql, full0, "no read of its own");
  nodes[1] = full([MINE], { state: "MERGED" }); github.readNext([p.key]);
  assert.equal((await github.observe([p], { background: true })).get(p.key)!.snapshot!.state, "MERGED");
});

test("1239: the page reads again every 15 s while something is queued, and shows the new line", async t => {
  const looked: number[] = []; let line = "Queued, 3rd in line";
  const { box: page } = await pageBox(t, () => [pageNode(250, { labels: { nodes: [{ name: "merge" }] }, ...checksOn([MINE]) })], {
    queueReads: { looked: async rows => { looked.push(rows.filter(r => r.state).length); }, of: (_r, n) => ({ at: NOW + 1, open: true, head: `h${n}`, base: "main", labels: ["merge"], check: { title: line, url: null } }) } });
  await page.read({ wait: true }); line = "Testing in batch 12";
  const v = await page.read(); assert.deepEqual(looked, [1]);
  assert.equal(v.prs[0]!.queueCheck?.title, "Testing in batch 12");
  assert.equal(queueMoving(v.prs, NOW), true); assert.equal(queueMoving([{ ...v.prs[0]!, labels: [] }], NOW), false);
});

const wait = (o: Partial<CheckWatch> = {}): CheckWatch => ({ id: "w", agentId: "a", workspaceId: "ws", prKey: "example/app#1", url: "", createdAt: new Date(NOW - 5e3).toISOString(), until: new Date(NOW + H).toISOString(), answering: false, runningHead: "h1", ...o });
const waited = (o: Partial<Snapshot> = {}): WatchedPr => ({ key: "example/app#1", repo: "example/app", number: 1, error: null, snapshot: { ...parsePr(full([run("test", "COMPLETED", "SUCCESS"), MINE]), "main", new Date(NOW).toISOString(), ["test"], LQ2), queue: LQ2, ...o } }) as WatchedPr;

test("1239.2: a wait in the queue ends once, with what the queue did", () => {
  const first = watchVerdict(wait(), waited(), NOW); assert.equal(first.fire, null, "its checks passed: the queue has it now"); assert.equal(first.next.queued, "in");
  assert.equal(watchVerdict(first.next, waited({ state: "MERGED" }), NOW).fire?.kind, "merged");
  // Out of the queue: only once it stays out, since a landing takes the label off first.
  const off = watchVerdict(first.next, waited({ labels: [] }), NOW); assert.equal(off.fire, null);
  assert.equal(watchVerdict(off.next, waited({ state: "MERGED", labels: [] }), NOW + 30_000).fire?.kind, "merged");
  assert.equal(watchVerdict(off.next, waited(), NOW + 30_000).next.outAt, undefined, "back in");
  const out = watchVerdict(off.next, waited({ labels: [] }), NOW + 61_000).fire!; assert.equal(out.kind, "queue-out"); assert.match(out.text, /left the merge queue without merging.*Queued, 3rd in line/);
  // Only an approval is missing: nothing for the agent to wait on.
  const needs = watchVerdict(wait(), waited({ reviewDecision: "REVIEW_REQUIRED" }), NOW).fire!; assert.equal(needs.kind, "queue-waits"); assert.match(needs.text, /still needs an approval/);
  // Its own failed check still ends the wait at once.
  assert.equal(watchVerdict(first.next, waited({ failedChecks: ["test"] }), NOW).fire?.kind, "failed");
});

test("1239.2: a queue that can't merge it ends the wait at once, unless it couldn't already when the wait began", () => {
  const stuck = waited({ labels: ["merge", "merge-blocked"], queueCheck: { title: "Tests failed in batch 12", url: null }, queueNext: NEXT });
  const fired = watchVerdict(wait({ queued: "in" }), stuck, NOW).fire!; assert.equal(fired.kind, "queue-stuck"); assert.match(fired.text, /Tests failed in batch 12/); assert.ok(fired.text.includes(NEXT));
  const just = watchVerdict(wait(), stuck, NOW); assert.equal(just.fire, null, "the agent may have just pushed the fix"); assert.equal(just.next.queued, "stuck");
  assert.equal(watchVerdict(just.next, waited(), NOW).next.queued, "in");
  assert.equal(watchVerdict(just.next, { ...stuck, snapshot: { ...stuck.snapshot!, observedAt: new Date(NOW + 11 * 60_000).toISOString() } }, NOW + 11 * 60_000).fire?.kind, "queue-stuck");
});

// ── Queues that work otherwise: every PR gets the label, or only a status ────

const EACH: RepoQueue = { kind: "label", label: "merge", check: "acme-queue", from: "setting", every: true };
const SHOWN: RepoQueue = { kind: "other", label: null, check: "acme-queue", from: "setting" };

test("1243: only the setting says every PR needs the label; landed stacks labelled throughout are left to the developer", () => {
  assert.deepEqual(resolveQueue({ setting: { kind: "label", label: "merge", check: "acme-queue", every: true }, graphite: false }), EACH);
  assert.equal("every" in resolveQueue({ setting: { kind: "label", label: "merge", every: false }, graphite: false }), false);
  assert.equal(queueSettingsLine(EACH).text, "Adds the label merge to every PR of a stack");
  const stack = (lower: Node[]) => [landed(1, { events: [label("merge"), moved("b2")] }), landed(2, { by: null, events: lower }), ...singles(SURE_STACKS + 1).slice(2)];
  assert.equal(detectQueue(repo({ landed: stack([label("merge")]) })).queue?.kind, "other");
  assert.deepEqual(detectQueue(repo({ landed: stack([]) })).queue, LQ, "one landed under the label without its own: the top one is enough");
});

test("1243: a PR is queued by its own label only", () => {
  const rows = [250, 251, 252].map((n, i) => ({ repo: "example/app", number: n, open: true, head: `b${n}`, base: i ? `b${n - 1}` : "main", labels: n === 252 ? ["merge"] : [], queue: EACH }));
  assert.equal(coveredBelow(rows).size, 0);
  assert.equal(coveredBelow(rows.map(r => ({ ...r, queue: LQ }))).size, 2);
});

test("1243: a stack joins with the label on each PR, lowest first; a failed write says which got it", async () => {
  const q = { queue: EACH }; const act = (f: ReturnType<typeof fake>, prs: Pr[], a: "merge" | "dequeue" = "merge") => new PrActions(null as never, f.github as never, f.graphite as never, { close() {} } as never).inboxAct(a, prs, {});
  const prs = three([q, q, q]); const f = fake(prs); const out = await act(f, prs);
  assert.deepEqual([out.state, out.merge], ["submitted", "queued"], out.result);
  assert.deepEqual(f.calls, ["+merge #250", "+merge #251", "+merge #252"]);
  const part = three([{ ...q, labels: ["merge"] }, q, q]); const g = fake(part); const rest = await act(g, part);
  assert.deepEqual(g.calls, ["+merge #251", "+merge #252"], "one already in keeps its label");
  assert.match(rest.result, /^Added #251, #252 to the merge queue/);
  const h = fake(prs); h.github.queueLabel = async p => { if (p.number === 251) throw new Error("GitHub said no"); h.calls.push(`+ #${p.number}`); };
  const failed = await act(h, prs);
  assert.notEqual(failed.state, "submitted"); assert.deepEqual(h.calls, ["+ #250"]);
  assert.match(failed.result, /^Added #250 to the merge queue\. Then #251: GitHub said no/);
  assert.equal(mergeScope({ prs }, "example/app#252")?.detail, "Adds the label to #250, #251 and #252, lowest first");
});

test("1243: Remove takes the labelled PRs above along and says how many; Undo takes the whole join back", async t => {
  const on = { queue: EACH, labels: ["merge"] }; const b = box(stackOf3([on, on, on]));
  assert.deepEqual([250, 251, 252].map(n => at(b, n).primary?.label), ["Remove 3 from merge queue", "Remove 2 from merge queue", "Remove from merge queue"]);
  assert.equal(at(box(stackOf3([on, on, { queue: EACH }])), 250).primary?.label, "Remove 2 from merge queue", "the one with no label isn't in it");
  const { box: page, acts } = await pageBox(t, () => threeNodes(), { labelQueues: { known: () => EACH, want: () => undefined }, queueFor: () => EACH });
  const out = await page.batch("merge", ["example/app#252"]);
  assert.deepEqual(acts, [{ action: "merge", chain: [250, 251, 252] }]);
  const undo = undoToast("merge", out.results)!;
  assert.deepEqual([undo.message, undo.runs[0]!.keys.length], ["Added 3 PRs to the merge queue", 3]);
  const back = await page.batch("dequeue", undo.runs[0]!.keys);
  assert.deepEqual(back.refused, []);
  assert.deepEqual(acts.slice(1), [252, 251, 250].map(n => ({ action: "dequeue", chain: [n] })), "each once, the top first");
});

test("1243: a Remove GitHub refuses on one PR still takes the others out, top first, each with its own result", async t => {
  const on = { labels: { nodes: [{ name: "merge" }] } };
  const run3 = async (refused: number, keys: string[]) => {
    const tried: number[] = [];
    const { box: page } = await pageBox(t, () => threeNodes([on, on, on]), { labelQueues: { known: () => EACH, want: () => undefined }, queueFor: () => EACH,
      act: async (_a, chain) => { const n = chain[0]!.number; tried.push(n); return n === refused ? { state: "failed", result: "HTTP 502" } : { state: "submitted", result: `Removed #${n}` }; } });
    await page.read({ wait: true }); const out = await page.batch("dequeue", keys);
    return { tried, results: out.results.map(r => [r.key.split("#")[1], r.state, r.result]) };
  };
  const top = await run3(252, ["example/app#250"]);
  assert.deepEqual(top.tried, [252, 251, 250], "the PR that was clicked leaves whatever happened above it");
  assert.deepEqual(top.results, [["252", "failed", "HTTP 502"], ["251", "submitted", "Removed #251"], ["250", "submitted", "Removed #250"]]);
  // The Undo of a join names every PR it added, the lowest first.
  const undo = await run3(251, [250, 251, 252].map(n => `example/app#${n}`));
  assert.deepEqual(undo.tried, [252, 251, 250]); assert.deepEqual(undo.results.map(r => r[1]), ["submitted", "failed", "submitted"]);
});

test("1243: fast-track puts both labels on each PR, the ones already queued too", async t => {
  const q: RepoQueue = { ...EACH, fast: "merge-first" };
  const { box: page, acts } = await pageBox(t, () => threeNodes([{ labels: { nodes: [{ name: "merge" }] } }]), { labelQueues: { known: () => q, want: () => undefined }, queueFor: () => q });
  await page.batch("fast_track", ["example/app#252"]);
  assert.deepEqual(acts, [{ action: "fast_track", chain: [250, 251, 252] }]);
});

test("1243.2: a queue set by its check alone shows its line, and nothing merges there", async () => {
  assert.deepEqual(resolveQueue({ setting: { kind: "other", check: "acme-queue" }, graphite: false }), SHOWN);
  assert.equal(queueSettingsLine(SHOWN).text, "Shows the status check acme-queue");
  const line = { title: "Queued, 3rd in line", url: "https://queue.example.com/3" };
  const r = at(box([inboxPr(270, { queue: SHOWN, queueCheck: line })]), 270);
  assert.equal(r.section, "ready", "never called queued by Follow-up"); assert.deepEqual([r.word.text, r.word.url], [line.title, line.url]);
  assert.equal(r.primary, null); assert.equal(mergeState(r).text, line.title); assert.equal(refuseWhy("merge", r), "merges another way here");
  assert.equal(at(box([inboxPr(270, { queue: SHOWN })]), 270).word.text, "Merges another way here");
  const node = pageNode(270, checksOn([run("test", "COMPLETED", "SUCCESS"), MINE]));
  assert.deepEqual([parsePrNode(node, ["kai-dev"], new Set(), SHOWN)!.checks.state, parsePrNode(node, ["kai-dev"], new Set(), SHOWN)!.queueCheck?.title], ["passed", line.title]);
  const prs = [tracked(270, { queue: SHOWN, queueCheck: line })];
  assert.match(mergeBlockers(prs[0]!)[0]!, /only shows its status/); assert.equal(prRowStatus(prs[0]!).label, line.title);
  assert.equal(prQueueState(prs[0]!), null);
  for (const action of ["merge", "auto_merge", "fast_track", "dequeue"] as const) {
    const f = fake(prs); const out = await new PrActions(null as never, f.github as never, f.graphite as never, { close() {} } as never).inboxAct(action, prs, {});
    assert.deepEqual([out.state, f.calls], ["failed", []], action);
  }
});

test("1243.2: a line only shown rides the narrow read while its check runs, and is never queued by it", async () => {
  const line = { title: "Queued, 3rd in line", url: "https://queue.example.com/3" };
  const shown = (o: Partial<QueuedPr> = {}) => queuedRow(1, { queue: SHOWN, labels: ["docs"], state: null, check: line, ...o });
  for (const [why, row] of [["finished", shown({ check: { ...line, done: true } })], ["no check on it", shown({ check: null })], ["no check named", shown({ queue: OTHER })]] as const) {
    const none = reads(() => [row], n => narrow(n, "Queued")); await none.q.tick(); await none.q.looked([row]);
    assert.equal(none.queries.length, 0, why);
  }
  const count = async (o: { waited?: string[]; page?: boolean }) => {
    const r = reads(() => [shown()], n => narrow(n, "Queued"), o);
    for (let i = 0; i < 16; i++) { await r.q.tick(); r.step(7_000); if (o.page) await r.q.looked([shown()]); r.step(8_000); }
    return r.queries.length;
  };
  assert.equal(await count({}), 8, "every 30 s"); assert.equal(await count({ waited: ["example/app#1"] }), 16); assert.ok(await count({ page: true }) <= 17);
  const both = reads(() => [shown(), queuedRow(2)], n => narrow(n, "Queued")); await both.q.tick(); assert.equal(both.queries.length, 1, "it shares a label queue's query");
  // No label of the queue's on it: it hasn't left anything, and its other labels are the full read's.
  let answer = (n: number): Node => narrow(n, "Queued, 1st in line", { labels: { nodes: [] } });
  const r = reads(() => [shown()], n => answer(n));
  await r.q.tick(); assert.deepEqual(r.moved, []);
  const row = { queue: SHOWN, labels: ["docs"], queueCheck: line };
  const next = withQueueRead(row, { head: "h1", base: "main" }, r.q.of("example/app", 1, NOW - 1));
  assert.deepEqual([next.queueCheck.title, next.labels], ["Queued, 1st in line", ["docs"]]);
  // Finished: read in full, and the open page searches once for it.
  answer = n => narrow(n, null, { commits: { nodes: [{ commit: { oid: `h${n}`, checkSuites: { nodes: [] }, status: { context: { context: "acme-queue", state: "SUCCESS", description: "Merged", targetUrl: null } } } }] } });
  r.step(30_000); await r.q.tick(); assert.deepEqual(r.moved.pop(), [["example/app#1"], false]);
  r.step(30_000); await r.q.looked([shown()]); assert.deepEqual(r.moved.pop(), [["example/app#1"], true]);
  r.step(30_000); await r.q.looked([shown()]); assert.deepEqual(r.moved.pop(), [["example/app#1"], false], "not in a loop");
});

test("1243.2: the workspace and the page show a new line only shown, without a full read", async t => {
  const nodes: Record<number, Node> = { 1: full([MINE]) }; const github = new Github(undefined, undefined, undefined, readBack(nodes) as never, () => NOW); github.workflow = async () => "github";
  github.queueSetting = () => ({ kind: "other", check: "acme-queue" });
  const p = pr({ key: "example/app#1", number: 1, snapshot: null }); let read: ReturnType<QueueReads["of"]> = null;
  github.queueReads = { of: () => read, forget() {} };
  p.snapshot = (await github.observe([p])).get(p.key)!.snapshot; assert.deepEqual([p.snapshot!.queue, p.snapshot!.queueCheck?.title], [SHOWN, "Queued, 3rd in line"]);
  const full0 = github.stats.graphql; const labels = p.snapshot!.labels;
  read = { at: NOW + 1, open: true, head: "h1", base: "main", labels: ["other"], check: { title: "Queued, 1st in line", url: null } };
  const next = (await github.observe([p], { background: true })).get(p.key)!.snapshot!;
  assert.deepEqual([next.queueCheck?.title, next.labels], ["Queued, 1st in line", labels]); assert.equal(github.stats.graphql, full0);
  assert.equal(prQueueState({ snapshot: next }, NOW), null);

  const looked: QueuedPr[][] = [];
  const { box: page } = await pageBox(t, () => [pageNode(250, checksOn([MINE]))], { labelQueues: { known: () => SHOWN, want: () => undefined }, queueFor: () => SHOWN,
    queueReads: { looked: async rows => { looked.push(rows); }, of: () => ({ ...read!, head: "h250" }) } });
  await page.read({ wait: true }); const v = await page.read();
  assert.deepEqual(looked.map(rows => rows.map(x => [x.state, x.check?.title])), [[[null, "Queued, 1st in line"]]]);
  assert.equal(v.prs[0]!.queueCheck?.title, "Queued, 1st in line");
  assert.equal(queueMoving(v.prs, NOW), true, "the page asks every 15 s"); assert.equal(at(box(v.prs), 250).section, "ready");
  assert.equal(queueMoving([{ ...v.prs[0]!, queueCheck: { title: "Merged", url: null, done: true } }], NOW), false);
});
