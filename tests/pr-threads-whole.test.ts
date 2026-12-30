// A row's "resolved of all" counts every review thread (invariant 400). The list read a PR's first 50 and took the rest
// for open, so a PR with all of them resolved read as unresolved. Every string and number here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { graphqlCost } from "./support/graphql-cost";
import { PrInbox, detailQuery, restThreadsQuery, rowNode, threadsByIdQuery, wholeThreads, type PrInboxDeps } from "../server/pr-inbox";

const NOW = Date.parse("2026-05-06T10:00:00Z");
const REPO = "birch-co/web";
let made = 0;
const wrote = (login: string, createdAt?: string) => ({ author: { login }, ...(createdAt ? { createdAt } : {}) });
const thread = (isResolved: boolean, by = "oskar-rev", reply?: string, at?: string) => ({ id: `T${made++}`, isResolved, first: { nodes: [wrote(by)] }, comments: { nodes: [wrote(by), ...reply ? [wrote(reply, at)] : []] } });
type Thread = ReturnType<typeof thread>;
/** As the list reads them: who wrote comes by the thread's id (invariant 1516). */
const bare = (c: ReturnType<typeof pageOf>) => ({ ...c, nodes: c.nodes.map(t => ({ id: t.id, isResolved: t.isResolved })) });
/** As a request that asks for the first and the last comment gets them: when the last was written only if it asks. */
const ends = (query: string) => (t: Thread) => { const [{ author, createdAt }] = t.comments.nodes.slice(-1) as [ReturnType<typeof wrote>]; return { ...t, comments: { nodes: [/comments\(last: 1\) \{ nodes \{ createdAt /.test(query) && createdAt ? { author, createdAt } : { author }] } }; };
/** GitHub's paging, in pages of 30 to keep the numbers small. */
const pageOf = (all: Thread[], after = 0, size = 30) => ({ totalCount: all.length, pageInfo: { hasNextPage: after + size < all.length, endCursor: String(Math.min(after + size, all.length)) }, nodes: all.slice(after, after + size) });
const pr = (n: number, all: Thread[]) => ({
  id: `PR_${n}`, number: n, title: `Change ${n}`, url: `https://github.com/${REPO}/pull/${n}`, state: "OPEN", isDraft: false, updatedAt: "2026-05-06T08:00:00Z",
  additions: 1, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: `b${n}`, headRefOid: "abc1234", author: { login: "fern-dev", name: "Fern" },
  repository: { nameWithOwner: REPO, viewerPermission: "WRITE" }, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE",
  isInMergeQueue: false, autoMergeRequest: null, commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: pageOf(all), labels: { nodes: [] },
});

function page(dir: string, threads: Record<number, Thread[]>, gh: { asked: string[]; prs?: string[][]; details?: number; down?: boolean; left?: number; /** Every PR's other fields. */ pr?: object }, clock = { now: NOW }) {
  const rateLimit = { cost: 1, get remaining() { return gh.left ?? 4900; }, limit: 5000, resetAt: "2026-05-06T11:00:00Z" };
  const all = () => Object.entries(threads).map(([n, t]) => ({ ...pr(Number(n), t), ...gh.pr }));
  const rest = (v: Record<string, unknown>, as: (c: ReturnType<typeof pageOf>) => object, size?: number) => {
    gh.asked.push(`${v.id} after ${v.after}`);
    if (gh.down) throw Object.assign(new Error("GitHub HTTP 502"), { status: 502 });
    return { data: { rateLimit, node: { reviewThreads: as(pageOf(threads[Number(String(v.id).slice(3))]!, Number(v.after), size)) } } };
  };
  return trackPersistence(dir, new PrInbox({
    dir, now: () => clock.now, on: () => true, workspaceOf: async () => null, act: async () => ({ state: "submitted", result: "ok" }),
    repoApi: checkedApi({ graphql: async (_repo: string, query: string, v: Record<string, unknown>) => {
      if (query === restThreadsQuery(true)) return rest(v, c => ({ ...c, nodes: c.nodes.map(ends(query)) }), 15); // half the list's page, as GitHub's
      const p = all().find(x => query === detailQuery(x.number)); if (p) gh.details = (gh.details ?? 0) + 1;
      return { data: { repository: { pullRequest: p && { ...p, rowCommits: { nodes: [] }, body: "", bodyHTML: "" } } } };
    } }) as PrInboxDeps["repoApi"],
    api: checkedApi({ accounts: async () => ["fern-dev"], graphqlAs: async (_a: string | null, query: string, v: Record<string, unknown>) => {
      if (query === restThreadsQuery(false)) return rest(v, bare);
      if (query === threadsByIdQuery) return { data: { rateLimit, nodes: Object.values(threads).flat().filter(x => (v.ids as string[]).includes(x.id)).map(ends(query)) } };
      if (/\bnodes\(ids:/.test(query)) gh.prs?.push(v.ids as string[]);
      if (/\bnodes\(ids:/.test(query)) return { data: { rateLimit, nodes: all().filter(p => (v.ids as string[]).includes(p.id)).map(p => ({ ...p, reviewThreads: bare(p.reviewThreads) })) } };
      return { data: { viewer: { login: "fern-dev" }, rateLimit, open: { nodes: all().map(p => ({ id: p.id, number: p.number, repository: p.repository })) }, merged: { nodes: [] }, requested: { nodes: [] } } };
    } }, { ownNodes: true }) as PrInboxDeps["api"],
  }));
}
const many = (n: number, resolved: boolean) => Array.from({ length: n }, () => thread(resolved));

test("a PR with more threads than one page counts them all, and only that PR costs another request", async t => {
  const gh = { asked: [] as string[] };
  const v = await page(await tempDir(t, "prs-whole-"), { 7: many(80, true), 8: [thread(true), thread(false)] }, gh).read({ wait: true });
  const row = (n: number) => v.prs.find(p => p.number === n)!;
  assert.deepEqual(row(7).threads, { resolved: 80, total: 80, fromOthers: false });
  assert.deepEqual(row(8).threads, { resolved: 1, total: 2, fromOthers: true });
  assert.deepEqual(gh.asked, ["PR_7 after 30", "PR_7 after 60"]);
});

test("an open thread past the first page still returns the PR to its author", async t => {
  const v = await page(await tempDir(t, "prs-whole-"), { 7: [...many(60, true), thread(false)] }, { asked: [] }).read({ wait: true });
  assert.deepEqual(v.prs[0]!.threads, { resolved: 60, total: 61, fromOthers: true });
});

test("a failed page keeps the last read's threads past the first page, and says so", async t => {
  const gh = { asked: [] as string[], down: false }, threads = { 7: [...many(60, true), thread(false)] };
  const inbox = page(await tempDir(t, "prs-whole-"), threads, gh);
  await inbox.read({ wait: true });
  gh.down = true;
  const kept = await inbox.read({ wait: true, fresh: true });
  assert.deepEqual(kept.prs[0]!.threads, { resolved: 60, total: 61, fromOthers: true });
  assert.match(kept.error ?? "", /from the last read/);
  threads[7] = [...threads[7], thread(true)];
  assert.deepEqual((await inbox.read({ wait: true, fresh: true })).prs[0]!.threads, { resolved: 60, total: 62, fromOthers: true }, "one it never saw counts as open");
});

test("a PR whose other threads weren't read counts as the last read's: an action before it is read again", async t => {
  const gh = { asked: [] as string[], prs: [] as string[][], down: false }, threads = { 7: many(60, true), 8: many(2, true) }, clock = { now: NOW };
  const inbox = page(await tempDir(t, "prs-whole-"), threads, gh, clock);
  await inbox.read({ wait: true });
  for (const n of [7, 8]) inbox.reviewSent(`${REPO}#${n}`, "comment");
  threads[7] = [...many(59, true), thread(false)]; gh.down = true;
  const later = async (ms: number) => { clock.now += ms; return (await inbox.read({ wait: true })).prs.find(p => p.number === 7)!.threads; };
  assert.equal((await later(60_000)).fromOthers, false);
  gh.down = false; gh.prs = [];
  assert.deepEqual(await later(1_000), { resolved: 59, total: 60, fromOthers: true });
  assert.deepEqual(gh.prs, [["PR_7"]], "8 was read whole");
});

test("the reserve counts the pages past the first before a refresh starts", async t => {
  const gh: { asked: string[]; left?: number } = { asked: [] };
  const inbox = page(await tempDir(t, "prs-whole-"), Object.fromEntries(Array.from({ length: 9 }, (_, i) => [7 + i, many(60, true)])), gh);
  await inbox.read({ wait: true });
  // A tenth of the limit is kept: nine PRs cost three points, and nine more for their other threads.
  gh.left = 510; gh.asked = [];
  assert.ok((await inbox.read({ wait: true, fresh: true })).waitUntil);
  assert.deepEqual(gh.asked, []);
});

test("a PR opened by its link counts them all too, and its own list still starts with the first page", async t => {
  const d = await page(await tempDir(t, "prs-whole-"), { 7: many(60, true) }, { asked: [] }).detail(`${REPO}#7`);
  assert.deepEqual(d.pr!.threads, { resolved: 60, total: 60, fromOthers: false });
  assert.equal(d.threadsCursor, "30", "Show more still has the rest");
});

test("a PR with more threads than a read takes says so, and its page counts the same", async t => {
  const inbox = page(await tempDir(t, "prs-whole-"), { 7: many(660, true) }, { asked: [] });
  const v = await inbox.read({ wait: true });
  assert.deepEqual(v.prs[0]!.threads, { resolved: 630, total: 660, fromOthers: false });
  assert.match(v.error ?? "", /more review threads than Follow-up reads/);
  const own = page(await tempDir(t, "prs-whole-"), { 7: many(660, true) }, { asked: [] });
  assert.deepEqual((await own.detail(`${REPO}#7`)).pr!.threads, v.prs[0]!.threads);
});

test("a PR past the limit is never read more often than any other", async t => {
  const reads = async (n: number) => {
    const gh = { asked: [] as string[], prs: [] as string[][], details: 0 }, clock = { now: NOW };
    const inbox = page(await tempDir(t, "prs-whole-"), { 7: many(n, true) }, gh, clock);
    await inbox.read({ wait: true }); await inbox.detail(`${REPO}#7`);
    inbox.reviewSent(`${REPO}#7`, "comment");
    // The open page asks for the list and the PR every half minute.
    for (let i = 0; i < 10; i++) { clock.now += 30_000; await inbox.read({ wait: true }); await inbox.detail(`${REPO}#7`); }
    return { list: gh.prs.length, page: gh.details };
  };
  assert.deepEqual(await reads(660), await reads(20));
});

test("a failed page never puts partial counts over a PR's whole ones on its page, and the next ask reads it again", async t => {
  for (const listed of [true, false]) {
    const gh = { asked: [] as string[], down: false }, clock = { now: NOW }, threads = { 7: [...many(60, true), thread(false)] };
    const inbox = page(await tempDir(t, "prs-whole-"), threads, gh, clock);
    if (listed) await inbox.read({ wait: true }); else await inbox.detail(`${REPO}#7`);
    gh.down = true;
    const whole = { resolved: 60, total: 61, fromOthers: true };
    assert.deepEqual((await inbox.detail(`${REPO}#7`, { again: true })).pr!.threads, whole, `listed: ${listed}`);
    gh.down = false; gh.asked = []; clock.now += 61_000;
    threads[7] = [...threads[7].slice(0, 60), { ...threads[7][60]!, isResolved: true }];
    assert.deepEqual((await inbox.detail(`${REPO}#7`)).pr!.threads, { resolved: 61, total: 61, fromOthers: false });
    assert.ok(gh.asked.length, "nothing else moved, and it was still read again");
  }
});

/** Oskar's change request on `commit`, sent at `hour`. */
const asked = (hour: number, commit: string, more: object = {}) => ({ reviewDecision: "CHANGES_REQUESTED",
  latestReviews: { nodes: [{ state: "CHANGES_REQUESTED", submittedAt: `2026-05-06T0${hour}:00:00Z`, commit: { oid: commit }, author: { __typename: "User", login: "oskar-rev" } }] }, ...more });
const again = { reviewRequests: { nodes: [{ requestedReviewer: { __typename: "User", login: "oskar-rev" } }] } };

test("a failed page keeps an earlier answer only for the change request it answered", async t => {
  const replied = () => [...many(60, true), thread(false, "oskar-rev", "fern-dev")];
  for (const listed of [true, false]) for (const [answer, before, all] of [["replied", asked(6, "abc1234"), replied()], ["pushed", asked(6, "old5678"), many(61, true)]] as const) {
    const gh: { asked: string[]; down?: boolean; pr?: object } = { asked: [], pr: before }, says = `${answer}, listed: ${listed}`;
    const inbox = page(await tempDir(t, "prs-whole-"), { 7: all }, gh);
    const row = async () => (await inbox.detail(`${REPO}#7`, { again: true })).pr!.answered;
    if (listed) assert.equal((await inbox.read({ wait: true })).prs[0]!.answered, answer, says); else assert.equal(await row(), answer, says);
    gh.down = true;
    assert.equal(await row(), answer, says);
    gh.pr = asked(7, "abc1234"); // Oskar asks again, on the head
    assert.equal(await row(), undefined, says);
  }
});

test("a push or a re-request answers a change request on its page, whatever threads weren't read; replies there don't", async t => {
  for (const [n, down] of [[60, true], [660, false]] as const) {
    const answer = async (pr: object, first = thread(true)) => (await page(await tempDir(t, "prs-whole-"), { 7: [first, ...many(n, true)] }, { asked: [], down, pr }).detail(`${REPO}#7`)).pr!.answered;
    assert.equal(await answer(asked(6, "old5678")), "pushed");
    assert.equal(await answer(asked(6, "abc1234", again)), "re-requested");
    assert.equal(await answer(asked(6, "abc1234"), thread(false, "oskar-rev", "fern-dev")), undefined);
  }
});

test("a reply past the first page counts from when it was written, on the PR's page as in the list", async t => {
  for (const [at, answer] of [["2026-05-06T05:00:00Z", undefined], ["2026-05-06T07:00:00Z", "replied"]] as const) {
    const inbox = page(await tempDir(t, "prs-whole-"), { 7: [...many(60, true), thread(false, "oskar-rev", "fern-dev", at)] }, { asked: [], pr: asked(6, "abc1234") });
    assert.equal((await inbox.detail(`${REPO}#7`)).pr!.answered, answer, `its page, replied at ${at}`);
    assert.equal((await inbox.read({ wait: true })).prs[0]!.answered, answer, `the list, replied at ${at}`);
  }
});

test("the list says replied only when every thread was read, now or by the last read", async t => {
  const pr = asked(6, "abc1234"), first = thread(false, "oskar-rev", "fern-dev");
  const failed: { asked: string[]; down?: boolean; pr: object } = { asked: [], down: true, pr }, threads = { 7: [first, ...many(60, true)] };
  const inbox = page(await tempDir(t, "prs-whole-"), threads, failed);
  const row = async () => (await inbox.read({ wait: true, fresh: true })).prs[0]!.answered;
  assert.equal(await row(), undefined, "a page failed on the first read");
  failed.down = false;
  assert.equal(await row(), "replied", "all read");
  failed.down = true;
  assert.equal(await row(), "replied", "the last read has the rest");
  threads[7] = [...threads[7], thread(false)];
  assert.equal(await row(), undefined, "one more came, and it wasn't read");
  const long = page(await tempDir(t, "prs-whole-"), { 7: [first, ...many(660, true)] }, { asked: [], pr });
  assert.equal((await long.read({ wait: true })).prs[0]!.answered, undefined, "past the limit");
});

test("a page of threads failed and the replies read are older than the change request: not answered, in the list and on its page", async t => {
  for (const before of [true, false]) for (const [at, answer] of [["2026-05-06T06:30:00Z", undefined], ["2026-05-06T07:30:00Z", "replied"]] as const) {
    const gh: { asked: string[]; down?: boolean; pr: object } = { asked: [], pr: asked(6, "abc1234"), down: !before };
    const inbox = page(await tempDir(t, "prs-whole-"), { 7: [thread(false, "oskar-rev", "fern-dev", at), ...many(60, true)] }, gh);
    const list = async () => (await inbox.read({ wait: true, fresh: true })).prs[0]!.answered, own = async () => (await inbox.detail(`${REPO}#7`, { again: true })).pr!.answered;
    if (before) assert.deepEqual([await list(), await own()], ["replied", "replied"], "read whole, for the first request");
    gh.down = true; gh.pr = asked(7, "abc1234"); // Oskar asks again, on the head
    // Read whole before, the list knows the rest, so only when the reply was written decides. Never read whole, nothing does.
    assert.equal(await list(), before ? answer : undefined, `the list, read whole before: ${before}, replied at ${at}`);
    if (!answer) assert.equal(await own(), undefined, `its page, read whole before: ${before}`);
  }
});

test("a page of the rest costs a point, with or without who wrote", () => {
  assert.deepEqual([graphqlCost(restThreadsQuery(false)), graphqlCost(restThreadsQuery(true))], [1, 1]);
});

test("the paging ends when GitHub keeps saying there is more", async () => {
  let asked = 0;
  await wholeThreads(rowNode(pr(7, many(60, true))), async () => { asked++; return { data: { node: { reviewThreads: { pageInfo: { hasNextPage: true, endCursor: "50" }, nodes: [] } } } }; });
  assert.equal(asked, 20);
});
