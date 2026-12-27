// The + beside Reviewers, Labels and Assignees (invariant 1468): one picker, one path (follow.pr-batch), an Undo that
// takes back exactly what was added, and the same reach for agents (pr_batch).
// Invented data only: people, repositories, numbers and labels are made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Github } from "../server/github";
import { PrActions } from "../server/pr-actions";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import { ReviewerSuggestions } from "../server/reviewer-config";
import { prBatchRpc } from "../shared/contracts";
import { RPC_TOOLS } from "../server/agent-parity";
import { buildInbox, foldedFacts, outcomeOver, refuseWhy, type InboxPr } from "../shared/pr-inbox";
import { afterWrite, undoFlow, undoToast, writeSlot } from "../shared/pr-undo";
import type { RepoQueue } from "../shared/merge-queue";
import type { Pr, Snapshot } from "../shared/model";
import { NOW, pr } from "./support/inbox-pr";
import { checkedApi } from "./support/checked-graphql";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { until } from "./support/until";

const rowOf = (p: InboxPr) => buildInbox({ prs: [p], logins: ["kai-dev"], now: NOW }).rows.get(`${p.repo}#${p.number}`)!;
const QUEUE = { kind: "label", label: "merge it", fast: "merge first", from: "setting" } as RepoQueue;
const TAGS = ["add_labels", "remove_labels", "add_assignees", "remove_assignees"] as const;

test("labels and assignees go on anyone's open PR where the developer may write, on GitHub only", () => {
  const theirs = { number: 4150, author: { login: "rin-q", name: "Rin Quill" }, requested: "you" as const };
  for (const a of TAGS) {
    assert.equal(refuseWhy(a, rowOf(pr({ ...theirs, canMerge: true })), ["bug"]), null, a);
    assert.match(refuseWhy(a, rowOf(pr({ ...theirs, canMerge: false })), ["bug"])!, /write access/, a);
    assert.match(refuseWhy(a, rowOf(pr({ number: 4151, repo: "gitlab.example.com/group/app", canMerge: true })), ["bug"])!, /GitLab/, a);
  }
});

test("a label that joins the merge queue is never put on here: adding it is a merge, with a merge's own checks", async () => {
  const row = rowOf(pr({ number: 4152, canMerge: true, queue: QUEUE }));
  assert.equal(refuseWhy("add_labels", row, ["bug"]), null);
  for (const l of ["merge it", "Merge It", "merge first"]) for (const a of ["add_labels", "remove_labels"] as const) assert.match(refuseWhy(a, row, ["bug", l])!, /merge queue/, `${a} ${l}`);
  // The worker reads the PR fresh and refuses again: the page's copy may be older than the queue's setting.
  const { actions, calls } = worker({ queue: QUEUE });
  const out = await actions.inboxAct("add_labels", [PR], {}, ["merge it"]);
  assert.equal(out.state, "failed"); assert.match(out.result, /merge queue/);
  assert.deepEqual(calls, []);
});

const PR: Pr = { key: "example/app#4153", repo: "example/app", number: 4153, stack: "s", parent: null, disposition: null, snapshot: null, error: null };
function worker(o: Partial<Snapshot> = {}) {
  const calls: unknown[] = [];
  const snapshot = { state: "OPEN", draft: false, head: "h2", headBranch: "feat/x", base: "main", complete: true, labels: ["ui"], ...o } as Snapshot;
  const github = { observe: async (prs: Pr[]) => new Map(prs.map(p => [p.key, { snapshot, error: null }])),
    setLabels: async (_p: unknown, l: string[], add: boolean) => { const want = l.filter(x => x.toLowerCase() !== "ui"); if (want.length) calls.push(["labels", add, want]); return want; },
    setAssignees: async (_p: unknown, l: string[], add: boolean) => { calls.push(["assignees", add, l]); return { done: l.filter(x => x !== "ada-r" && x !== "out-sider"), left: l.filter(x => x === "out-sider") }; } };
  return { calls, actions: new PrActions(null as never, github as never, { merge: async () => undefined, invalidate: () => undefined } as never, { close() {} } as never) };
}

test("only what wasn't there is added, and that is what Undo takes back; a push since is no reason to refuse", async () => {
  const { actions, calls } = worker();
  const out = await actions.inboxAct("add_labels", [PR], { [PR.key]: "h1" }, ["ui", "bug"]);
  assert.deepEqual([out.state, out.asked, out.result], ["submitted", ["bug"], "Added bug."]);
  assert.deepEqual((await actions.inboxAct("add_labels", [PR], {}, ["UI"])).asked, [], "already on: nothing sent, nothing to undo");
  assert.deepEqual((await actions.inboxAct("add_assignees", [PR], {}, ["rin-q", "ada-r"])).asked, ["rin-q"]);
  assert.deepEqual(calls, [["labels", true, ["bug"]], ["assignees", true, ["rin-q", "ada-r"]]]);
  const some = await actions.inboxAct("add_assignees", [PR], {}, ["rin-q", "out-sider"]);
  assert.deepEqual([some.asked, some.left, some.result], [["rin-q"], ["out-sider"], "Assigned rin-q. GitHub can't assign out-sider here."], "one GitHub left out is named, and isn't Undo's");
});

test("a label past the PR read's first 30 counts as there before: nothing is sent, and Undo never takes it off", async () => {
  const has = [...Array.from({ length: 34 }, (_, i) => `team/${i}`), "Needs Design"]; const ran: string[][] = [];
  const github = new Github(async args => { ran.push(args); return args.includes("POST") ? "[]" : JSON.stringify(has); }, undefined, undefined, checkedApi({ async graphql() { return {}; }, async rest() { return {}; } }) as never);
  const snapshot = { state: "OPEN", draft: false, head: "h2", headBranch: "feat/x", base: "main", complete: true, labels: has.slice(0, 30) } as unknown as Snapshot;
  const actions = new PrActions(null as never, Object.assign(github, { observe: async (prs: Pr[]) => new Map(prs.map(p => [p.key, { snapshot, error: null }])) }) as never, { merge: async () => undefined, invalidate: () => undefined } as never, { close() {} } as never);
  assert.deepEqual((await actions.inboxAct("add_labels", [PR], {}, ["needs design"])).asked, []);
  assert.ok(!ran.some(a => a.includes("POST")), "nothing sent");
  assert.deepEqual((await actions.inboxAct("add_labels", [PR], {}, ["needs design", "bug"])).asked, ["bug"]);
  assert.ok(ran.some(a => a.some(x => x.includes("/labels?per_page="))), "every label is read");
});

test("GitHub drops people it can't assign without an error, so its answer is read; one it has no label for is never made", async () => {
  const ran: string[][] = []; let on = ["ada-r"];
  const github = new Github(async args => {
    ran.push(args); const who = args.filter(a => a.startsWith("assignees[]=")).map(a => a.slice(12));
    if (args.includes("POST")) on = [...on, ...who.filter(w => w !== "out-sider")]; if (args.includes("DELETE")) on = on.filter(x => !who.includes(x));
    return JSON.stringify(on);
  }, undefined, undefined, checkedApi({ async graphql() { return {}; }, async rest(_r: string, path: string) { if (path.endsWith("/nope")) throw Object.assign(new Error("HTTP 404"), { status: 404 }); return {}; } }) as never);
  assert.deepEqual(await github.setAssignees(PR, ["Ada-R", "rin-q", "out-sider"], true), { done: ["rin-q"], left: ["out-sider"] }, "Ada was assigned before, so Undo leaves them");
  await assert.rejects(github.setAssignees(PR, ["out-sider"], true), /can't assign out-sider/);
  assert.deepEqual(await github.setAssignees(PR, ["rin-q"], false), { done: ["rin-q"], left: [] });
  assert.deepEqual(on, ["ada-r"]);
  await assert.rejects(github.setAssignees(PR, ["example/web"], true), /never a team/);
  ran.length = 0; on = [];
  await github.setLabels(PR, ["bug", "area/ui"], true);
  assert.deepEqual(ran[1]!.slice(1), ["--method", "POST", "repos/example/app/issues/4153/labels", "-f", "labels[]=bug", "-f", "labels[]=area/ui"]);
  await assert.rejects(github.setLabels(PR, ["nope"], true), /has no label nope, so nothing was added/);
  ran.length = 0; on = ["bug", "area/ui"];
  await github.setLabels(PR, ["bug", "area/ui"], false);
  assert.deepEqual(ran.slice(1).map(a => a[3]), ["repos/example/app/issues/4153/labels/bug", "repos/example/app/issues/4153/labels/area%2Fui"]);
});

test("Undo: the toast shows at once, and takes back exactly what each PR got", () => {
  const key = "example/app#4153"; const pushed: string[] = []; const ran: unknown[] = [];
  const fx = { push: (m: string) => pushed.push(m), update: (_i: number, m: string) => { pushed.push(m); }, dismiss: () => { pushed.push("gone"); }, run: (...a: unknown[]) => { ran.push(a); } };
  const flow = undoFlow("add_labels", [key], fx);
  assert.deepEqual(pushed, ["Labels added to #4153"]);
  flow.settle([{ key, state: "submitted", result: "ok", reviewers: ["bug"] }]); flow.undo();
  assert.deepEqual(ran, [["remove_labels", [key], ["bug"]]]);
  undoFlow("add_assignees", [key], fx).settle([{ key, state: "failed", result: "no" }]);
  assert.deepEqual(pushed.slice(-2), ["Assigned #4153", "gone"]);
  assert.equal(undoToast("add_assignees", [{ key, state: "submitted", result: "ok", reviewers: ["rin-q"] }, { key: "example/app#4154", state: "submitted", result: "ok", reviewers: ["rin-q"] }])!.message, "Assigned 2 PRs");
});

test("a row shows its labels at once, two adds in a row both stay, and its own button is back when it is done", () => {
  const p = pr({ number: 4155, labels: ["ui"], canMerge: true });
  assert.deepEqual(afterWrite(afterWrite(p, "add_labels", ["bug"]), "remove_labels", ["UI"]).labels, ["bug"]);
  assert.equal(afterWrite(p, "add_assignees", ["rin-q"]), p, "a GitHub row has no assignees: the pane's read does");
  assert.notEqual(writeSlot("add_labels", ["bug"]), writeSlot("add_labels", ["docs"]));
  assert.equal(writeSlot("add_labels", ["bug"]), writeSlot("remove_labels", ["bug"]), "an Undo replaces what it undoes");
  // A label's own @ is part of its name, and a comma too.
  const at = pr({ number: 4155, labels: ["@bug"], canMerge: true });
  assert.deepEqual(afterWrite(at, "add_labels", ["bug"]).labels, ["@bug", "bug"]);
  assert.deepEqual(afterWrite(at, "remove_labels", ["bug"]).labels, ["@bug"]);
  assert.notEqual(writeSlot("add_labels", ["a,b"]), writeSlot("add_labels", ["a", "b"]));
  for (const a of TAGS) { assert.ok(outcomeOver({ action: a, phase: "done" }, undefined), a); assert.ok(!outcomeOver({ action: a, phase: "failed" }, undefined), a); }
});

test("folded, Assignees and Labels show where the developer may write, as Reviewers does; elsewhere only with something to say", () => {
  const ids = (p: InboxPr, edit: boolean) => foldedFacts(p, { linked: [], assignees: [] }, [], edit).map(f => [f.id, f.text]);
  assert.deepEqual(ids(pr({ number: 4156 }), true).slice(-2), [["assignees", "Nobody assigned"], ["labels", "No labels"]]);
  assert.ok(!ids(pr({ number: 4156 }), false).some(([id]) => id === "assignees" || id === "labels"));
  assert.deepEqual(ids(pr({ number: 4156, labels: ["ui", "bug"] }), false).at(-1), ["labels", "ui, bug"]);
  assert.ok(!foldedFacts(pr({ number: 4156 }), undefined, [], true).some(f => f.id === "assignees"), "nobody assigned is said only once it is read");
});

const node = (o: Record<string, unknown> = {}) => ({
  number: 4157, title: "Cache the price list", url: "https://github.com/example/app/pull/4157", state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 8, deletions: 1, changedFiles: 2, baseRefName: "main", headRefName: "feat/cache", headRefOid: "def5678",
  author: { login: "kai-dev", name: "Kai Doe" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [{ name: "ui" }] }, ...o,
});
test("through the page's batch: the pane's assignees are right at once, names are checked, and a batch says what it added", async t => {
  const dir = await tempDir(t, "pr-tags-"); const acts: unknown[][] = [];
  const detail = { ...node(), body: "Words.", bodyHTML: "<p>Words.</p>", assignees: { nodes: [{ login: "ada-r", name: "Ada Reyes" }] } };
  const deps: PrInboxDeps = { dir, now: () => NOW, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => ({ data: { repository: { pullRequest: detail } } }) }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [node()] }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async (...a) => { acts.push(a); return { state: "submitted", result: "ok", asked: a[4] as string[] }; } };
  const inbox = trackPersistence(dir, new PrInbox(deps)); const key = "example/app#4157";
  await inbox.read({ wait: true });
  assert.deepEqual((await inbox.detail(key)).assignees.map(a => a.login), ["ada-r"]);
  assert.deepEqual((await inbox.batch("add_assignees", [key], ["rin-q"])).results[0]!.reviewers, ["rin-q"]);
  assert.deepEqual((await inbox.detail(key)).assignees.map(a => a.login), ["ada-r", "rin-q"]);
  await inbox.batch("add_assignees", [key], ["kai-dev"]);
  assert.deepEqual((await inbox.detail(key)).assignees.at(-1), { login: "kai-dev", name: "Kai Doe" }, "the developer on their own PR reads by name, as after the next read");
  await inbox.batch("remove_assignees", [key], ["kai-dev"]);
  await inbox.batch("remove_assignees", [key], ["rin-q"]);
  assert.deepEqual((await inbox.detail(key)).assignees.map(a => a.login), ["ada-r"]);
  await assert.rejects(inbox.batch("add_labels", [key]), /takes names: labels/);
  for (const [action, ok] of [["add_assignees", false], ["add_labels", true]] as const) assert.equal(prBatchRpc.input.safeParse({ action, keys: [key], reviewers: ["needs design"] }).success, ok, action);
  await inbox.batch("add_labels", [key], ["needs design"]);
  assert.deepEqual(acts.map(a => [a[0], a[4]]), [["add_assignees", ["rin-q"]], ["add_assignees", ["kai-dev"]], ["remove_assignees", ["kai-dev"]], ["remove_assignees", ["rin-q"]], ["add_labels", ["needs design"]]]);
  await inbox.close();
});

test("assigned while the pane's read is out: the older answer never takes the person off again, nor puts one back", async t => {
  const dir = await tempDir(t, "pr-tags-race-"); let clock = NOW; let hold: (() => void) | null = null, asked = false;
  const people = () => ({ nodes: [{ login: "ada-r", name: "Ada Reyes" }] });
  const deps: PrInboxDeps = { dir, now: () => clock, on: () => true, workspaceOf: async () => null,
    // GitHub's answer is made when the read starts, and arrives after the write.
    repoApi: checkedApi({ graphql: async () => { const reply = { data: { repository: { pullRequest: { ...node(), body: "Words.", bodyHTML: "<p>Words.</p>", assignees: people() } } } }; asked = true; await new Promise<void>(done => { hold = done; }); return reply; } }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [node()] }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async (...a) => ({ state: "submitted", result: "ok", asked: a[4] as string[] }) };
  const inbox = trackPersistence(dir, new PrInbox(deps)); const key = "example/app#4157";
  await inbox.read({ wait: true });
  const pane = inbox.detail(key); await until(() => asked, "the pane's read to start");
  clock += 7;
  await inbox.batch("add_assignees", [key], ["kai-dev"]); await inbox.batch("remove_assignees", [key], ["ada-r"]);
  clock += 7; hold!();
  assert.deepEqual((await pane).assignees, [{ login: "kai-dev", name: "Kai Doe" }]);
  assert.deepEqual((await inbox.detail(key)).assignees.map(a => a.login), ["kai-dev"], "and the kept read has it too");
  await inbox.close();
});

test("labels added, taken off with another and added again: the row's copy follows the order they were written", async t => {
  const dir = await tempDir(t, "pr-tags-order-"); let clock = NOW;
  const deps: PrInboxDeps = { dir, now: () => clock++, on: () => true, workspaceOf: async () => null,
    repoApi: checkedApi({ graphql: async () => { throw new Error("no read expected"); } }),
    api: checkedApi({ accounts: async () => ["kai-dev"], graphqlAs: async () => ({ data: { viewer: { login: "kai-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [node()] }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
    act: async (...a) => ({ state: "submitted", result: "ok", asked: a[4] as string[] }) };
  const inbox = trackPersistence(dir, new PrInbox(deps)); const key = "example/app#4157";
  await inbox.read({ wait: true });
  await inbox.batch("add_labels", [key], ["bug"]); await inbox.batch("remove_labels", [key], ["bug", "ui"]); await inbox.batch("add_labels", [key], ["bug"]);
  const rows = (inbox as unknown as { withWrites(p: InboxPr[]): InboxPr[] }).withWrites([pr({ number: 4157, labels: ["ui"] })]);
  assert.deepEqual(rows[0]!.labels, ["bug"]);
  await inbox.close();
});

test("an agent has the same reach: pr_batch takes labels or assignees with their actions, and no row repeats them", () => {
  const tool = RPC_TOOLS.find(x => x.name === "pr_batch")!; const keys = ["example/app#4157"];
  const ok = (o: object) => tool.input.safeParse({ keys, ...o }).success;
  assert.ok(ok({ action: "add_labels", labels: ["needs design"] }) && ok({ action: "remove_assignees", assignees: ["rin-q"] }));
  assert.ok(!ok({ action: "add_labels" }) && !ok({ action: "add_labels", assignees: ["rin-q"] }) && !ok({ action: "merge", labels: ["bug"] }));
  assert.deepEqual((tool as { toRpc: (a: unknown, c: string) => unknown }).toRpc({ action: "add_labels", keys, labels: ["bug"] }, "a"), { action: "add_labels", keys, reviewers: ["bug"], by: "agent" });
});

test("the picker's labels are the repository's, read once and kept, beside its people", async () => {
  const paths: string[] = [];
  const s = new ReviewerSuggestions({ rest: async (_r: string, path: string) => { paths.push(path); return path.includes("/labels") ? [{ name: "bug" }, { name: "area/ui" }] : []; } } as never);
  assert.deepEqual((await s.suggest("example/app", true)).suggestions.map(x => [x.login, x.kind]), [["bug", "label"], ["area/ui", "label"]]);
  await s.suggest("example/app", true); await s.suggest("example/app");
  assert.equal(paths.filter(p => p.includes("/labels")).length, 1); assert.ok(paths.some(p => p.includes("/collaborators")));
});

test("a second label right after the first: focus calls off the close the last blur started", () => {
  const picker = readFileSync(new URL("../client/reviewers.tsx", import.meta.url), "utf8");
  const timer = /onBlur=\{\(\) => \{ (\w+)\.current = setTimeout\(\(\) => setOpen\(false\), \d+\); \}\}/.exec(picker)?.[1];
  assert.ok(timer, "the blur's close is kept, so it can be called off");
  assert.ok(picker.includes(`onFocus={() => { clearTimeout(${timer}.current); setFocused(true); setOpen(true); }}`));
});
