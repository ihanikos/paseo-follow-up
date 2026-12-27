// Invariant 871 (`a-page-batch-replies-once-queued`) on the whole Pull requests page (#880): the page's own queued
// settlement (client/prs.tsx, the `queued` map's effect: batchResults with { queued, read, stale }, then setPending
// for an uncertain result with a reason), driven through stubbed follow.pr-batch / follow.pr-inbox replies.
// tests/pr-batch-ack-row.test.ts draws the row parts from a built outcome; this one renders PrsPage and presses the row.
import { test } from "node:test";
import assert from "node:assert/strict";
import { defaultScheduler, notifyManager, QueryClientProvider } from "@tanstack/react-query";
import { act, create, createElement, theme, type Rendered, type TestNode } from "./support/render";
import { testQueryClient } from "./support/query-client";
import { until } from "./support/until";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { emptyReviewerConfig, reviewerConfig, setReviewerConfig } from "../shared/reviewers";
import { RESTARTED_BEFORE_ANSWER } from "../shared/pr-undo";
import { MOVED_MS } from "../shared/steady-rows";
import { PrInbox, type PrInboxDeps } from "../server/pr-inbox";
import type { PrInboxView } from "../shared/pr-inbox";
import { NOW } from "./support/inbox-pr";

const { PrsPage } = await import("../client/prs");
const { PRS_KEY } = await import("../client/prs-entry");
const { toastsNow, dismissToast } = await import("../client/toast-store");
const { shownToasts } = await import("./support/native/plugin-ui.mjs" as string) as { shownToasts: string[] };
const { rpc, rpcCalls } = await import("./support/native/plugin-client.mjs" as string) as { rpc: { reply: (name: string, input: unknown) => unknown }; rpcCalls: { name: string; input: any }[] };

// Invented: a fictional repository, people and words.
const KEY = "example/app#7312";
const node = (n: number) => ({
  number: n, title: `Trim the sync queue ${n}`, url: `https://github.com/example/app/pull/${n}`, state: "OPEN", isDraft: false,
  updatedAt: "2026-03-10T09:00:00Z", additions: 6, deletions: 2, changedFiles: 1, baseRefName: "main", headRefName: `feat/trim-${n}`, headRefOid: `fab${n}`,
  author: { login: "noa-dev", name: "Noa Park" }, repository: { nameWithOwner: "example/app", viewerPermission: "WRITE" },
  reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE", isInMergeQueue: false, autoMergeRequest: null,
  commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});
const deps = (dir: string): PrInboxDeps => ({
  dir, now: () => NOW, on: () => true, workspaceOf: async () => null,
  repoApi: checkedApi({ graphql: async () => { throw new Error("no GitHub read expected"); } }),
  api: checkedApi({ accounts: async () => ["noa-dev"], graphqlAs: async () => ({ data: { viewer: { login: "noa-dev" }, rateLimit: { remaining: 4990, limit: 5000, cost: 1, resetAt: "2026-03-10T13:00:00Z" }, open: { nodes: [node(7312)] }, merged: { nodes: [] }, requested: { nodes: [] } } }) }),
  act: async () => { throw new Error("the page's stub answers follow.pr-batch"); },
});

/** One real worker read, for the page's view shape: its PR, logins and sections (the boots and outcomes are the test's). */
async function baseView(t: import("node:test").TestContext): Promise<PrInboxView> {
  const dir = await tempDir(t, "pr-batch-ack-page-");
  const inbox = trackPersistence(dir, new PrInbox(deps(dir)));
  const v = await inbox.read({ wait: true });
  await inbox.close();
  assert.ok(v.prs.some(p => `${p.repo}#${p.number}` === KEY), `the worker's read holds the PR: ${JSON.stringify(v).slice(0, 600)}`);
  return { ...v, outcomes: {}, reading: false };
}

const textOf = (n: TestNode | string): string => typeof n === "string" ? n : n.children.map(textOf).join("");
const labelled = (r: Rendered, label: string) => r.root.findAll(n => n.props.accessibilityRole === "button" && (n.props.accessibilityLabel === label || n.props.title === label) && typeof n.type !== "string");
const rowText = (r: Rendered) => textOf(r.root);

type Served = { view: PrInboxView };
/** The page under the strict native stand-in: follow.pr-inbox serves `served.view`, follow.pr-batch replies `reply`. */
async function page(t: import("node:test").TestContext, served: Served, reply: object) {
  const prior = rpc.reply;
  rpcCalls.length = 0;
  rpc.reply = (name, _input) => name === "follow.pr-inbox" ? structuredClone(served.view)
    : name === "follow.pr-batch" ? structuredClone(reply)
    : null;
  const client = testQueryClient({ defaultOptions: { queries: { retry: false } } });
  // TanStack Query tells its observers on a later timer by default: here at once, so a read lands in the page (and its
  // settle effect runs) inside the act that awaited it, and a check that nothing changed reads the page after the read.
  notifyManager.setScheduler(cb => cb()); t.after(() => notifyManager.setScheduler(defaultScheduler));
  const orig = console.error; console.error = () => {};
  let r!: Rendered;
  await act(() => { r = create(createElement(QueryClientProvider, { client }, createElement(PrsPage, { theme, compact: false, params: {}, deps: {} }))); });
  t.after(async () => { await act(() => { r.unmount(); }); client.clear(); rpc.reply = prior; console.error = orig; });
  await act(async () => { await until(() => rowText(r).includes("Trim the sync queue 7312"), "the page's list"); });
  // A row the list just placed refuses a press for MOVED_MS (invariant 489): a person's press comes after it.
  const placed = performance.now();
  await act(async () => { await until(() => performance.now() - placed > MOVED_MS, "the list's move window to pass"); });
  /** Reads again now (the page's own refetch, as its poll does) and waits for it to land. */
  const reread = async () => {
    const before = client.getQueryState(PRS_KEY)?.dataUpdateCount ?? 0;
    await act(async () => { await client.invalidateQueries({ queryKey: PRS_KEY }); });
    await act(async () => { await until(() => (client.getQueryState(PRS_KEY)?.dataUpdateCount ?? 0) > before && !client.isFetching(), "the page's read"); });
  };
  return { r, client, reread };
}

/** Presses the row's Add reviewers and waits for the batch's reply to be taken in. */
async function addReviewers(r: Rendered, client: { isFetching(): number }) {
  const [add] = labelled(r, "Add reviewers");
  assert.ok(add, `the row offers Add reviewers: ${rowText(r).slice(0, 300)}`);
  await act(async () => { add!.props.onPress(); });
  await act(async () => { await until(() => rpcCalls.some(c => c.name === "follow.pr-batch") && !client.isFetching(), "the batch's reply"); });
  const sent = rpcCalls.find(c => c.name === "follow.pr-batch")!.input;
  assert.equal(sent.ack, true, "the page asks for the queued reply");
  assert.deepEqual(sent.keys, [KEY]);
}

const BATCH = "b4-1773133200000";
const ackReply = { batch: BATCH, boot: "w1", refused: [], results: [{ key: KEY, state: "running", result: "" }] };
const running = (batch = BATCH) => ({ [KEY]: { action: "add_reviewers", state: "running" as const, result: "", at: NOW, batch } });

async function withReviewers(t: import("node:test").TestContext) {
  const saved = reviewerConfig(); t.after(() => setReviewerConfig(saved));
  setReviewerConfig({ ...emptyReviewerConfig(), repos: { "example/app": [{ login: "lev-q", name: null }] } });
}

test("a-page-batch-replies-once-queued: a read from another boot without the batch keeps the row unconfirmed with Check, never cleared, no Retry", async t => {
  await withReviewers(t);
  const base = await baseView(t);
  const served: Served = { view: { ...base, boot: "w1" } };
  const { r, client, reread } = await page(t, served, ackReply);
  // The ack: boot w1, the PR running. The worker's next read (same boot) still runs it.
  served.view = { ...base, boot: "w1", outcomes: running() };
  await addReviewers(r, client);
  await reread();
  assert.doesNotMatch(rowText(r), /restarted before/, "running on the same boot: nothing settled yet");
  // A restart: boot w2, and no outcome for the batch.
  served.view = { ...base, boot: "w2", outcomes: {} };
  await reread();
  assert.match(rowText(r), new RegExp(RESTARTED_BEFORE_ANSWER.slice(0, 40)), "the row says the restart came before GitHub answered");
  assert.ok(labelled(r, "Check").length > 0, "with Check");
  assert.equal(labelled(r, "Retry").length, 0, "never a blind Retry");
  // Later reads from the new boot keep it: never cleared to nothing.
  await reread(); await reread();
  assert.match(rowText(r), new RegExp(RESTARTED_BEFORE_ANSWER.slice(0, 40)), "still unconfirmed after more reads");
  assert.ok(labelled(r, "Check").length > 0);
  assert.equal(labelled(r, "Retry").length, 0);
});

test("a-page-batch-replies-once-queued: a same-boot read without the batch waits, and the batch's own outcome settles it", async t => {
  await withReviewers(t);
  const base = await baseView(t);
  const served: Served = { view: { ...base, boot: "w1" } };
  const { r, client, reread } = await page(t, served, ackReply);
  // A read from the same boot that lacks the batch (it left before the ack): the batch waits, the row stays running.
  served.view = { ...base, boot: "w1", outcomes: {} };
  await addReviewers(r, client);
  await reread(); await reread();
  assert.doesNotMatch(rowText(r), /restarted before|didn't confirm|no answer/i, "no unconfirmed line from a same-boot read");
  assert.equal(labelled(r, "Check").length, 0, "nothing to check yet");
  assert.ok(labelled(r, "Add reviewers").every(n => n.props.disabled), "the row still runs the batch (its button spins), not offering it again");
  // The batch's outcome lands: submitted settles the row.
  served.view = { ...base, boot: "w1", outcomes: { [KEY]: { action: "add_reviewers", state: "submitted", result: "Requested lev-q.", at: NOW, batch: BATCH, reviewers: ["lev-q"] } } };
  await reread();
  assert.doesNotMatch(rowText(r), /restarted before/);
  assert.equal(labelled(r, "Retry").length, 0);
});

test("a-page-batch-replies-once-queued: an earlier batch's outcome in a same-boot read is no answer for this batch (no takeover)", async t => {
  await withReviewers(t);
  const base = await baseView(t);
  const served: Served = { view: { ...base, boot: "w1" } };
  const { r, client, reread } = await page(t, served, ackReply);
  // An older batch (b3) failed this PR; the read still carries it after this batch's (b4) ack.
  served.view = { ...base, boot: "w1", outcomes: { [KEY]: { action: "add_reviewers", state: "failed", result: "GitHub said no to an older ask", at: NOW, batch: "b3-1773133100000" } } };
  await addReviewers(r, client);
  await reread(); await reread();
  assert.doesNotMatch(rowText(r), /restarted before/, "not settled as unconfirmed");
  // Settling would clear the page's own running and show the older failure with Retry: it waits instead.
  assert.equal(labelled(r, "Retry").length, 0, "the older batch's failure doesn't take this row over");
  // This batch's own outcome on a restart still reads unconfirmed.
  served.view = { ...base, boot: "w2", outcomes: { [KEY]: { action: "add_reviewers", state: "failed", result: "GitHub said no to an older ask", at: NOW, batch: "b3-1773133100000" } } };
  await reread();
  assert.match(rowText(r), new RegExp(RESTARTED_BEFORE_ANSWER.slice(0, 40)));
  assert.ok(labelled(r, "Check").length > 0);
});

test("merged-stays-merged: Merge says it merged in a toast, and a slow read from before the click never brings the button back", async t => {
  const base = await baseView(t);
  const ready = { ...base, prs: base.prs.map(p => ({ ...p, decision: "approved" as const, mergeable: "clean" as const, canMerge: true, checks: { ...p.checks, state: "passed" as const } })) };
  const served: Served = { view: { ...ready, boot: "w1", turn: { w1: 1 } } };
  const { r, client, reread } = await page(t, served, ackReply);
  for (const x of toastsNow()) dismissToast(x.id);
  const merge = () => labelled(r, "Merge").filter(n => !n.props.disabled);
  assert.ok(merge().length > 0, `the row offers Merge: ${rowText(r).slice(0, 400)}`);
  const old = structuredClone(served.view);
  served.view = { ...ready, boot: "w1", turn: { w1: 3 }, prs: ready.prs.map(p => ({ ...p, state: "MERGED" as const, mergedAt: NOW })), outcomes: { [KEY]: { action: "merge", state: "submitted", result: "Merged #7312.", at: NOW, batch: BATCH } } };
  await act(async () => { merge()[0]!.props.onPress(); });
  await act(async () => { await until(() => toastsNow().some(x => x.message === "Merged #7312."), "the merge's toast"); });
  assert.equal(toastsNow().filter(x => x.message === "Merged #7312.").length, 1, "said once");
  assert.equal(merge().length, 0);
  // The read that left before the click answers last.
  served.view = { ...old, turn: { w1: 2 } };
  await reread();
  assert.equal(merge().length, 0, "the older read changes nothing");
  assert.equal(client.isFetching(), 0);
  for (const x of toastsNow()) dismissToast(x.id);
});

test("a-plus-adds-in-place: Retry on a failed Undo sends the names to take back again, and people GitHub left out are named", async t => {
  await withReviewers(t);
  const base = await baseView(t); const sent = () => rpcCalls.filter(c => c.name === "follow.pr-batch").map(c => c.input);
  const settled = (o: object, batch = BATCH) => ({ ...base, boot: "w1", outcomes: { [KEY]: { action: "add_reviewers", state: "submitted" as const, result: "", at: NOW, batch, ...o } } });
  const served: Served = { view: { ...base, boot: "w1" } };
  const { r, client, reread } = await page(t, served, ackReply); shownToasts.length = 0;
  served.view = { ...base, boot: "w1", outcomes: running() };
  await addReviewers(r, client);
  served.view = settled({ reviewers: ["lev-q"], left: ["out-sider"] });
  await reread();
  assert.deepEqual(shownToasts, ["GitHub can't assign out-sider here."]);
  const undo = toastsNow().at(-1)!.actions.find(a => a.label === "Undo")!;
  served.view = settled({ action: "remove_reviewers", state: "failed", result: "GitHub didn't answer." });
  await act(async () => { undo.onPress(); });
  await act(async () => { await until(() => sent().length === 2 && !client.isFetching(), "the Undo's reply"); });
  await reread();
  const [retry] = labelled(r, "Retry"); assert.ok(retry, `the failed Undo offers Retry: ${rowText(r).slice(0, 400)}`);
  await act(async () => { retry!.props.onPress(); });
  await act(async () => { await until(() => sent().length === 3 && !client.isFetching(), "the Retry's call"); });
  assert.deepEqual(sent().slice(1).map(i => [i.action, i.reviewers]), [["remove_reviewers", ["lev-q"]], ["remove_reviewers", ["lev-q"]]]);
  for (const x of toastsNow()) dismissToast(x.id);
});
