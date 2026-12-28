// Invariant 400.2 `a-refresh-pays-for-open-threads-only`. 2026-12-28: an hour of reviewing on the Pull requests page used
// up the account's GitHub limit and the list stood still until the reset. A refresh cost about 1.1 points per PR, nearly
// all of it for who began and last wrote in up to 50 threads on every PR. Every string and number here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { graphqlCost } from "./support/graphql-cost";
import { PrInbox, detailsQuery, threadsByIdQuery, THREADS_CHUNK, type PrInboxDeps } from "../server/pr-inbox";

const START = Date.parse("2026-05-06T10:00:00Z"), MIN = 60_000;
const REPO = "birch-co/web", ME = "fern-dev", OTHER = "moss-dev";
type Thread = { id: string; isResolved: boolean; by: string; last: string };
type Fake = { login: string; prs: Map<number, { author: string; decision: string; threads: Thread[]; total?: number }>; points: number; asked: { threads: string[][]; searches: number }; threadReply?: (ids: string[]) => Record<string, any> };

const author = (login: string) => ({ nodes: [{ author: { login } }] });
const node = (n: number, p: { author: string; decision: string; threads: Thread[]; total?: number }) => ({
  id: `PR_${n}`, number: n, title: `Change ${n}`, url: `https://github.com/${REPO}/pull/${n}`, state: "OPEN", isDraft: false, updatedAt: "2026-05-06T08:00:00Z",
  additions: 1, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: `b${n}`, headRefOid: "abc1234", author: { login: p.author, name: "Invented" },
  repository: { nameWithOwner: REPO, viewerPermission: "WRITE" }, reviewDecision: p.decision, mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE",
  isInMergeQueue: false, autoMergeRequest: null, commits: { nodes: [] }, reviewRequests: { nodes: [] }, labels: { nodes: [] },
  latestReviews: { nodes: p.decision === "CHANGES_REQUESTED" ? [{ state: "CHANGES_REQUESTED", submittedAt: "2026-05-06T07:00:00Z", commit: { oid: "abc1234" }, author: { __typename: "User", login: OTHER } }] : [] },
  reviewThreads: { totalCount: p.total ?? p.threads.length, nodes: p.threads.map(t => ({ id: t.id, isResolved: t.isResolved })) },
});
/** GitHub for some accounts: each request is charged by its own text. A PR's own read never says who wrote in a thread. */
function github(fakes: Fake[]) {
  return checkedApi({
    accounts: async () => fakes.map(f => f.login),
    graphqlAs: async (account: string | null, query: string, variables: Record<string, unknown>): Promise<Record<string, any>> => {
      const f = fakes.find(x => x.login === account)!;
      const cost = graphqlCost(query, variables); f.points += cost;
      const rateLimit = { cost, remaining: 4900, limit: 5000, resetAt: "2026-05-06T11:00:00Z" };
      const ids = variables.ids as string[] | undefined;
      if (query === threadsByIdQuery) {
        f.asked.threads.push(ids!);
        if (f.threadReply) return f.threadReply(ids!);
        const all = new Map([...f.prs.values()].flatMap(p => p.threads).map(t => [t.id, t]));
        return { data: { rateLimit, nodes: ids!.map(id => { const t = all.get(id); return t ? { id, first: author(t.by), comments: author(t.last) } : null; }) } };
      }
      if (ids) return { data: { rateLimit, nodes: ids.map(id => { const n = Number(id.slice(3)), p = f.prs.get(n); return p ? node(n, p) : null; }) } };
      f.asked.searches++;
      return { data: { viewer: { login: f.login }, rateLimit, open: { nodes: [...f.prs.keys()].map(n => ({ id: `PR_${n}`, number: n, repository: { nameWithOwner: REPO } })) }, merged: { nodes: [] }, requested: { nodes: [] } } };
    },
  }, { ownNodes: true });
}
const fake = (login: string, prs: Fake["prs"]): Fake => ({ login, prs, points: 0, asked: { threads: [], searches: 0 } });
const thread = (id: string, o: Partial<Thread> = {}): Thread => ({ id, isResolved: false, by: OTHER, last: OTHER, ...o });
const mine = (threads: Thread[], decision = "REVIEW_REQUIRED", total?: number) => ({ author: ME, decision, threads, ...(total ? { total } : {}) });
const page = (dir: string, api: PrInboxDeps["api"], clock = { now: START }) => trackPersistence(dir, new PrInbox({ dir, now: () => clock.now, on: () => true, workspaceOf: async () => null,
  repoApi: checkedApi({ graphql: async () => ({}) }), api, act: async () => ({ state: "submitted", result: "ok" }) }));
const fresh = async (inbox: PrInbox) => { const v = await inbox.read({ wait: true, fresh: true }); return { v, row: (n: number) => v.prs.find(p => p.number === n)! }; };

test("the price is GitHub's own: what rateLimit(dryRun: true) said on 2026-12-28", () => {
  const ids = (n: number) => ({ ids: Array.from({ length: n }, (_, i) => `x${i}`) });
  assert.deepEqual([graphqlCost(detailsQuery, ids(20)), graphqlCost(detailsQuery, ids(100)), graphqlCost(threadsByIdQuery, ids(100))], [2, 11, 2]);
  // The read as it was, each PR's threads with their first and last comment.
  const was = detailsQuery.replace("nodes { id isResolved }", "nodes { isResolved first: comments(first: 1) { nodes { author { login } } } comments(last: 1) { nodes { author { login } } } }");
  assert.notEqual(was, detailsQuery);
  assert.deepEqual([graphqlCost(was, ids(20)), graphqlCost(was, ids(100))], [22, 111]);
});

/** At most this many of an account's 5000 points for an hour of steady reviewing (docs/prs.md#what-a-refresh-costs). */
const HOUR_POINTS = 1_500;
test("a-refresh-pays-for-open-threads-only: an hour of reviewing with 140 PRs on each of two accounts stays far below the limit", async t => {
  const prs = () => new Map(Array.from({ length: 140 }, (_, i) => [200 + i, mine([thread(`T${i}a`, { last: i % 2 ? ME : OTHER }), ...Array.from({ length: 6 }, (_, k) => thread(`T${i}r${k}`, { isResolved: true }))])]));
  const fakes = [fake(ME, prs()), fake("fern-work", prs())];
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github(fakes), clock);
  // The page asks every 30 s; a verdict goes every 90 s, and the page asks right after it.
  for (let s = 0; s < 3600; s += 30) {
    clock.now = START + s * MIN / 60;
    if (s % 90 === 60) inbox.reviewSent(`${REPO}#${200 + s / 30 % 140}`, "approve");
    await inbox.read({ wait: true });
  }
  assert.ok(fakes[0]!.asked.searches >= 60, `the list is read at least as often as before (${fakes[0]!.asked.searches})`);
  t.diagnostic(`${fakes[0]!.points} points, ${fakes[0]!.asked.searches} reads`);
  for (const f of fakes) assert.ok(f.points <= HOUR_POINTS, `${f.points} points in the hour, at most ${HOUR_POINTS}`);
});

test("only unresolved threads are asked for, a hundred at a time; with none there is no second read", async t => {
  const none = fake(ME, new Map([[301, mine([thread("R1", { isResolved: true })])], [302, mine([])]]));
  const quiet = await fresh(page(await tempDir(t, "prs-points-"), github([none])));
  assert.deepEqual(none.asked.threads, []);
  assert.deepEqual(quiet.row(301).threads, { resolved: 1, total: 1, fromOthers: false });
  const many = fake(ME, new Map(Array.from({ length: 6 }, (_, i) => [310 + i, mine([...Array.from({ length: 40 }, (_, k) => thread(`M${i}-${k}`)), thread(`R${i}`, { isResolved: true })])])));
  await fresh(page(await tempDir(t, "prs-points-"), github([many])));
  assert.deepEqual(many.asked.threads.map(x => x.length).sort((a, b) => b - a), [THREADS_CHUNK, THREADS_CHUNK, 40]);
  assert.ok(!many.asked.threads.flat().some(id => id.startsWith("R")));
});

test("whose turn it is reads as before: the last word in each open thread, and a change request answered in all of them", async t => {
  const f = fake(ME, new Map([
    [321, mine([thread("A1")])], [322, mine([thread("A2", { last: ME }), thread("A3", { isResolved: true })])],
    [323, mine([thread("A4", { last: ME })], "CHANGES_REQUESTED")], [324, mine([thread("A5", { last: ME }), thread("A6")], "CHANGES_REQUESTED")],
    // More than the 50 a PR's read holds: the count is GitHub's, the turn is from those 50.
    [325, mine(Array.from({ length: 50 }, (_, k) => thread(`B${k}`, { last: k === 49 ? OTHER : ME })), "REVIEW_REQUIRED", 63)],
  ]));
  const { row } = await fresh(page(await tempDir(t, "prs-points-"), github([f])));
  assert.deepEqual([321, 322, 325].map(n => row(n).threads), [{ resolved: 0, total: 1, fromOthers: true }, { resolved: 1, total: 2, fromOthers: false }, { resolved: 0, total: 63, fromOthers: true }]);
  assert.deepEqual([row(323).answered, row(324).answered], ["replied", undefined]);
});

for (const [name, reply] of [
  ["the threads' read fails", () => { throw new Error("GitHub HTTP 502"); }],
  ["GitHub gives null for the threads", (ids: string[]) => ({ data: { rateLimit: { cost: 1, remaining: 4900, limit: 5000 }, nodes: ids.map(() => null) } })],
] as const) test(`${name}: each row says what it said before, with its new counts, until the next read`, async t => {
  const f = fake(ME, new Map([
    [331, mine([thread("C1")])], [332, mine([thread("C2", { last: ME })])],
    [333, mine([thread("C3", { last: ME })], "CHANGES_REQUESTED")], [334, mine([thread("C4")], "CHANGES_REQUESTED")],
  ]));
  const inbox = page(await tempDir(t, "prs-points-"), github([f]));
  await fresh(inbox);
  f.threadReply = reply;
  // Meanwhile each gets one more thread, never read before.
  for (const [n, p] of f.prs) p.threads.push(thread(`N${n}`, { last: ME }));
  const during = await fresh(inbox);
  assert.match(during.v.error ?? "", /from the last read/, "the page says so");
  assert.deepEqual([331, 332].map(n => during.row(n).threads), [{ resolved: 0, total: 2, fromOthers: true }, { resolved: 0, total: 2, fromOthers: false }]);
  assert.deepEqual([during.row(333).answered, during.row(334).answered], ["replied", undefined]);
  delete f.threadReply;
  f.prs.get(332)!.threads[0]!.last = OTHER;
  const after = await fresh(inbox);
  assert.equal(after.v.error, null);
  assert.equal(after.row(332).threads.fromOthers, true, "nothing of the failed read stays");
});

test("a first read without the threads' authors still counts them open, and never says a change request is answered", async t => {
  const f = fake(ME, new Map([[341, mine([thread("D1")])], [342, mine([thread("D2", { last: ME })], "CHANGES_REQUESTED")]]));
  f.threadReply = () => { throw new Error("GitHub HTTP 502"); };
  const { v, row } = await fresh(page(await tempDir(t, "prs-points-"), github([f])));
  assert.deepEqual(row(341).threads, { resolved: 0, total: 1, fromOthers: false });
  assert.equal(row(342).answered, undefined);
  assert.match(v.error ?? "", /from the last read/);
});

test("a thread resolved or answered between the two reads is at most one refresh late", async t => {
  const f = fake(ME, new Map([[351, mine([thread("E1")])], [352, mine([thread("E2")])]]));
  const inbox = page(await tempDir(t, "prs-points-"), github([f]));
  f.threadReply = ids => {
    f.prs.get(351)!.threads[0]!.isResolved = true; f.prs.get(352)!.threads[0]!.last = ME;
    return { data: { nodes: ids.map(id => ({ id, first: author(OTHER), comments: author(id === "E2" ? ME : OTHER) })) } };
  };
  const between = await fresh(inbox);
  assert.equal(between.v.error, null);
  assert.deepEqual([351, 352].map(n => between.row(n).threads), [{ resolved: 0, total: 1, fromOthers: true }, { resolved: 0, total: 1, fromOthers: false }]);
  delete f.threadReply;
  const next = await fresh(inbox);
  assert.deepEqual([351, 352].map(n => next.row(n).threads), [{ resolved: 1, total: 1, fromOthers: false }, { resolved: 0, total: 1, fromOthers: false }]);
});
