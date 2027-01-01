// Invariant 1516 `a-refresh-pays-for-open-threads-only`. 2026-12-28: an hour of reviewing on the Pull requests page used
// up the account's GitHub limit and the list stood still until the reset. A refresh cost about 1.1 points per PR, nearly
// all of it for who began and last wrote in up to 50 threads on every PR. Every string and number here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { graphqlCost } from "./support/graphql-cost";
import { httpApi } from "../server/github-api";
import { GithubUsage, withGithub } from "../server/github-usage";
import { githubHeld, olderView, type InboxPr, type PrInboxView } from "../shared/pr-inbox";
import { mergeInboxViews } from "../shared/prs-fleet";
import { PrInbox, detailsQuery, threadsByIdQuery, THREADS_CHUNK, type PrInboxDeps } from "../server/pr-inbox";

const START = Date.parse("2026-05-06T10:00:00Z"), MIN = 60_000;
const REPO = "birch-co/web", ME = "fern-dev", OTHER = "moss-dev";
type Thread = { id: string; isResolved: boolean; by: string; last: string; /** When the last comment was written, if GitHub says. */ at?: string };
type Pr = { author: string; decision: string; threads: Thread[]; total?: number; head?: string; draft?: boolean; on?: number; /** When the change request was sent. */ asked?: string; /** Whose review is asked. */ review?: string };
type Fake = { login: string; remaining?: number; prs: Map<number, Pr>; points: number; asked: { threads: string[][]; searches: number; prs: number[][] }; threadReply?: (ids: string[]) => Record<string, any>; /** Runs once GitHub has its answer to a read of PRs by id, before it sends it. */ onPrs?: () => Promise<void>; onSearch?: () => Promise<void> };

const author = (login: string, createdAt?: string) => ({ nodes: [{ author: { login }, ...(createdAt ? { createdAt } : {}) }] });
const node = (n: number, p: Pr) => ({
  id: `PR_${n}`, number: n, title: `Change ${n}`, url: `https://github.com/${REPO}/pull/${n}`, state: "OPEN", isDraft: !!p.draft, updatedAt: "2026-05-06T08:00:00Z",
  additions: 1, deletions: 1, changedFiles: 1, baseRefName: p.on ? `b${p.on}` : "main", headRefName: `b${n}`, headRefOid: p.head ?? "abc1234", author: { login: p.author, name: "Invented" },
  baseRef: { associatedPullRequests: { nodes: p.on ? [{ number: p.on, state: "OPEN" }] : [] } },
  repository: { nameWithOwner: REPO, viewerPermission: "WRITE", defaultBranchRef: { name: "main" } }, reviewDecision: p.decision, mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE",
  isInMergeQueue: false, autoMergeRequest: null, commits: { nodes: [] }, reviewRequests: { nodes: p.review ? [{ requestedReviewer: { __typename: "User", login: p.review } }] : [] }, labels: { nodes: [] },
  latestReviews: { nodes: p.decision === "CHANGES_REQUESTED" ? [{ state: "CHANGES_REQUESTED", submittedAt: p.asked ?? "2026-05-06T07:00:00Z", commit: { oid: "abc1234" }, author: { __typename: "User", login: OTHER } }] : [] },
  reviewThreads: { totalCount: p.total ?? p.threads.length, nodes: p.threads.map(t => ({ id: t.id, isResolved: t.isResolved })) },
});
/** GitHub for some accounts: each request is charged by its own text. A PR's own read never says who wrote in a thread. */
function github(fakes: Fake[]) {
  return checkedApi({
    accounts: async () => fakes.map(f => f.login),
    graphqlAs: async (account: string | null, query: string, variables: Record<string, unknown>): Promise<Record<string, any>> => {
      const f = fakes.find(x => x.login === account)!;
      const cost = graphqlCost(query, variables); f.points += cost;
      const rateLimit = { cost, remaining: f.remaining ?? 4900, limit: 5000, resetAt: "2026-05-06T11:00:00Z" };
      const ids = variables.ids as string[] | undefined;
      if (query === threadsByIdQuery) {
        f.asked.threads.push(ids!);
        if (f.threadReply) return f.threadReply(ids!);
        const all = new Map([...f.prs.values()].flatMap(p => p.threads).map(t => [t.id, t]));
        return { data: { rateLimit, nodes: ids!.map(id => { const t = all.get(id); return t ? { id, first: author(t.by), comments: author(t.last, t.at) } : null; }) } };
      }
      if (ids) f.asked.prs.push(ids.map(id => Number(id.slice(3))).sort((a, b) => a - b));
      if (ids) { const nodes = ids.map(id => { const n = Number(id.slice(3)), p = f.prs.get(n); return p ? node(n, p) : null; }); await f.onPrs?.(); return { data: { rateLimit, nodes } }; }
      f.asked.searches++;
      await f.onSearch?.();
      return { data: { viewer: { login: f.login }, rateLimit, open: { nodes: [...f.prs.keys()].map(n => ({ id: `PR_${n}`, number: n, repository: { nameWithOwner: REPO } })) }, merged: { nodes: [] }, requested: { nodes: [...f.prs].filter(([, p]) => p.review === f.login).map(([n]) => ({ number: n, repository: { nameWithOwner: REPO } })) } } };
    },
  }, { ownNodes: true });
}
const fake = (login: string, prs: Fake["prs"]): Fake => ({ login, prs, points: 0, asked: { threads: [], searches: 0, prs: [] } });
const thread = (id: string, o: Partial<Thread> = {}): Thread => ({ id, isResolved: false, by: OTHER, last: OTHER, ...o });
const mine = (threads: Thread[], decision = "REVIEW_REQUIRED", total?: number) => ({ author: ME, decision, threads, ...(total ? { total } : {}) });
const page = (dir: string, api: PrInboxDeps["api"], clock = { now: START }, more: Partial<PrInboxDeps> = {}) => trackPersistence(dir, new PrInbox({ dir, now: () => clock.now, on: () => true, workspaceOf: async () => null,
  repoApi: checkedApi({ graphql: async () => ({}) }), api, act: async () => ({ state: "submitted", result: "ok" }), ...more }));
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
const HOUR_POINTS = 1_250;
test("a-refresh-pays-for-open-threads-only: an hour of reviewing with 140 PRs on each of two accounts stays far below the limit", async t => {
  const prs = () => new Map(Array.from({ length: 140 }, (_, i) => [200 + i, mine([thread(`T${i}a`, { last: i % 2 ? ME : OTHER }), ...Array.from({ length: 6 }, (_, k) => thread(`T${i}r${k}`, { isResolved: true }))])]));
  const fakes = [fake(ME, prs()), fake("fern-work", prs())];
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github(fakes), clock);
  // The page asks every 30 s; a verdict goes every 90 s, and the page asks right after it, for that PR alone.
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

const minute = async (inbox: PrInbox, clock: { now: number }, ms = MIN) => { clock.now += ms; const v = await inbox.read({ wait: true }); return { v, row: (n: number) => v.prs.find(p => p.number === n)! }; };
const plain = (ns: number[]) => new Map<number, Pr>(ns.map(n => [n, mine([])]));

test("a-press-reads-its-own-stack: after a verdict the page reads that PR and its stack, never the whole list again", async t => {
  const f = fake(ME, plain(Array.from({ length: 60 }, (_, i) => 400 + i)));
  // 402 on 401 on 400, and 410 alone.
  f.prs.get(401)!.on = 400; f.prs.get(402)!.on = 401;
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  const first = await fresh(inbox);
  f.asked.prs = []; const before = f.points;
  for (const p of f.prs.values()) p.decision = "APPROVED";
  inbox.reviewSent(`${REPO}#401`, "approve");
  const after = await minute(inbox, clock, 5_000);
  assert.deepEqual(f.asked.prs, [[400, 401, 402]]);
  assert.equal(f.asked.searches, 1, "no search");
  assert.ok(f.points - before <= 2, `${f.points - before} points`);
  assert.deepEqual([400, 401, 402, 410].map(n => after.row(n).decision), ["approved", "approved", "approved", "required"]);
  assert.equal(after.v.at, first.v.at, "the list's own time stays");
  await minute(inbox, clock);
  assert.equal(f.asked.searches, 2, "the whole list keeps its minute");
});

test("a verdict sent while the whole list is on its way is read after it, never hidden by the older answer", async t => {
  const f = fake(ME, plain([420, 421]));
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  await fresh(inbox);
  let go!: () => void, asked!: () => void; const gate = new Promise<void>(r => { go = r; }), reached = new Promise<void>(r => { asked = r; });
  f.onPrs = async () => { delete f.onPrs; asked(); await gate; };
  clock.now += MIN;
  const whole = inbox.read({ wait: true });
  await reached;
  f.prs.get(420)!.draft = true;
  inbox.reviewSent(`${REPO}#420`, "comment");
  go(); assert.equal((await whole).prs.find(p => p.number === 420)!.draft, false, "asked before the press");
  assert.equal((await minute(inbox, clock, 1_000)).row(420).draft, true);
});

test("a-merge-status-says-what-is-known: a read of an action's own PRs, also while GitHub's limit holds the list, names the rows it brings", async t => {
  const f = fake(ME, plain([450, 451]));
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  await fresh(inbox);
  const key = (n: number) => `${REPO}#${n}`;
  /** The page's read right after an action on 450, with GitHub's answer still out. */
  const during = async () => { let go!: () => void, asked!: () => void; const gate = new Promise<void>(r => { go = r; }), reached = new Promise<void>(r => { asked = r; });
    f.onPrs = async () => { delete f.onPrs; asked(); await gate; };
    inbox.reviewSent(key(450), "comment"); clock.now += 1_000; const v = await inbox.read();
    await reached; go(); await inbox.read({ wait: true }); return v; };
  const checked = (v: PrInboxView) => [450, 451].map(n => !githubHeld(v, key(n), clock.now) && !!v.reading && (!v.readingKeys || v.readingKeys.includes(key(n))));
  const own = await during();
  assert.deepEqual(own.readingKeys, [key(450)]); assert.deepEqual(checked(own), [true, false]);
  // Under a tenth left the list waits for the reset; the PR acted on is read all the same, also seen over two hosts.
  f.remaining = 300; assert.ok((await minute(inbox, clock)).v.waitUntil);
  const held = await during();
  assert.ok(held.waitUntil); assert.deepEqual(checked(held), [true, false]);
  const idle = { ...held, prs: [], reading: false, readingKeys: undefined, waitUntil: null };
  assert.deepEqual(checked(mergeInboxViews([{ hostId: "a", view: held }, { hostId: "b", view: idle }], "a").view), [true, false]);
  // The whole list's own read brings every row.
  f.remaining = 4900; clock.now += 61 * MIN;
  const whole = await inbox.read(); assert.equal(whole.reading, true); assert.equal(whole.readingKeys, undefined);
  await inbox.read({ wait: true });
});

test("a-merge-status-says-what-is-known: every read that is out names the rows it brings, a reread with a search queued behind it too", async t => {
  const GL = "gitlab.example.com/birch-co/web", key = (n: number) => `${REPO}#${n}`, keys = [key(460), key(461), `${GL}#7`];
  const gated = () => { let open!: () => void, reach!: () => void; const gate = new Promise<void>(r => { open = r; }), reached = new Promise<void>(r => { reach = r; }); return { open, reached, wait: async () => { reach(); await gate; } }; };
  const setup = async (remaining: number, gitlab = true) => {
    const f = fake(ME, plain([460, 461])), clock = { now: START }; let gl: ReturnType<typeof gated> | null = null, mr: InboxPr | null = null;
    const inbox = page(await tempDir(t, "prs-points-"), github([f]), clock, gitlab ? { gitlab: { hosts: () => ["gitlab.example.com"], list: async () => { await gl?.wait(); return { login: ME, prs: mr ? [mr] : [], bodies: {} }; } } } : {});
    const { row } = await fresh(inbox); mr = { ...row(460), repo: GL, number: 7, url: `https://${GL}/-/merge_requests/7` };
    f.remaining = remaining; await minute(inbox, clock);
    /** An action on 460, its own read held at GitHub, and GitLab's answer held as well. */
    const act = () => { const own = gated(); gl = gated(); f.onPrs = async () => { delete f.onPrs; await own.wait(); }; inbox.reviewSent(key(460), "comment"); clock.now += 1_000; return { own, gl }; };
    /** Which rows the page says it is checking: 460, 461 and GitLab's, alone, beside an idle host and beside one that reads every row. */
    const checking = (v: PrInboxView) => {
      const said = (x: PrInboxView) => keys.map(k => !githubHeld(x, k, clock.now) && !!x.reading && (!x.readingKeys || x.readingKeys.includes(k)));
      const idle = { ...v, prs: [], reading: false, readingKeys: undefined, waitUntil: null };
      const shown = said(v).map((on, i) => on && v.prs.some(p => `${p.repo}#${p.number}` === keys[i]));
      for (const other of [idle, { ...idle, reading: true }]) assert.deepEqual(said(mergeInboxViews([{ hostId: "a", view: v }, { hostId: "b", view: other }], "a").view), shown, "the same over two hosts");
      return shown;
    };
    return { inbox, clock, act, checking, holdGitlab: () => gl = gated() };
  };
  const held = await setup(300);
  const { own, gl } = held.act();
  const both = await held.inbox.read({ fresh: true }); await own.reached;
  assert.ok(both.waitUntil); assert.deepEqual(held.checking(both), [true, false, true], "held: the reread's PR, and GitLab's from the search behind it");
  own.open(); await gl.reached;
  assert.deepEqual(held.checking(await held.inbox.read()), [false, false, true], "held: GitLab's search alone");
  gl.open(); await held.inbox.read({ wait: true });
  assert.deepEqual(held.checking(await held.inbox.read()), [false, false, false], "nothing is out");

  const alone = await setup(300, false), only = alone.act();
  assert.deepEqual(alone.checking(await alone.inbox.read({ fresh: true })), [true, false, false], "held without GitLab: the reread alone");
  only.own.open(); await alone.inbox.read({ wait: true });

  const free = await setup(4900), a = free.act();
  assert.deepEqual(free.checking(await free.inbox.read()), [true, false, false], "the reread alone");
  assert.deepEqual(free.checking(await free.inbox.read({ fresh: true })), [true, true, true], "the search queued behind it brings every row");
  a.own.open(); a.gl.open(); await free.inbox.read({ wait: true });

  // Under a fifth left only background reads stop: the page's own search brings every row, a background one GitLab's.
  const low = await setup(700); low.clock.now += 11 * MIN; await low.inbox.warm(); low.clock.now += 11 * MIN;
  const back = low.holdGitlab(), warm = low.inbox.warm(); await back.reached;
  const during = await low.inbox.read();
  assert.equal(during.waitUntil, null); assert.deepEqual(low.checking(during), [false, false, true], "a background search GitHub's reserve holds");
  back.open(); await warm;
  const paged = low.holdGitlab(); assert.deepEqual(low.checking(await low.inbox.read({ fresh: true })), [true, true, true], "the page's own");
  paged.open(); await low.inbox.read({ wait: true });
});

test("when a PR can't be read on its own, the whole list is read instead", async t => {
  const f = fake(ME, plain([530, 531]));
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  await fresh(inbox);
  f.onPrs = async () => { delete f.onPrs; throw new Error("GitHub HTTP 502"); };
  f.prs.get(530)!.decision = "APPROVED";
  inbox.reviewSent(`${REPO}#530`, "approve");
  assert.equal((await minute(inbox, clock, 1_000)).row(530).decision, "approved");
  assert.equal(f.asked.searches, 2);
});

test("the-open-pr-outlasts-the-limit: background reads stop first, then the list, and the open PR still shows a new commit", async t => {
  const f = fake(ME, plain([440, 441]));
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  await fresh(inbox);
  await inbox.detail(`${REPO}#440`).catch(() => undefined);
  // Under a fifth left: the badge's read stops, the open page's goes on.
  f.remaining = 700; f.asked.prs = [];
  clock.now += 11 * MIN; await inbox.warm();
  assert.deepEqual(f.asked.prs, [], "background: held");
  f.prs.get(441)!.head = "new0441";
  const low = await minute(inbox, clock, 1_000);
  assert.equal(low.row(441).headSha, "new0441"); assert.equal(low.v.waitUntil, null);
  // Under a tenth: the list waits and says so.
  await inbox.detail(`${REPO}#440`).catch(() => undefined);
  f.remaining = 300;
  assert.ok((await minute(inbox, clock)).v.waitUntil);
  f.asked.prs = []; const searches = f.asked.searches;
  f.prs.get(440)!.head = "new0440"; f.prs.get(441)!.head = "newer441";
  const out = await minute(inbox, clock);
  assert.deepEqual([out.row(440).headSha, out.row(441).headSha], ["new0440", "new0441"]);
  assert.deepEqual(f.asked.prs, [[440]]); assert.equal(f.asked.searches, searches);
  // A verdict is read too.
  f.prs.get(441)!.decision = "APPROVED"; inbox.reviewSent(`${REPO}#441`, "approve");
  assert.equal((await minute(inbox, clock, 1_000)).row(441).decision, "approved");
});

test("a whole read an action asked for is never lost to a held one: the page reads right after it, or right after the reset", async t => {
  const f = fake(ME, plain([550, 551]));
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  await fresh(inbox);
  f.remaining = 700; f.asked.prs = [];
  let go!: () => void; const gate = new Promise<void>(r => { go = r; });
  f.onSearch = async () => { delete f.onSearch; await gate; };
  // Something changed other PRs too, and the worker's read is the first to go; the page asks while it is on its way.
  f.prs.get(551)!.head = "new0551"; inbox.queueChanged();
  const held = inbox.warm();
  assert.equal((await inbox.read()).reading, true);
  go(); await held;
  assert.deepEqual(f.asked.prs, [], "the reserve held it");
  assert.equal((await minute(inbox, clock, 1_000)).row(551).headSha, "new0551", "a second later, not a minute");
  // The page's own read held too: nothing until the reset, then at once.
  const reset = Date.parse("2026-05-06T11:00:00Z");
  f.remaining = 4900; clock.now = reset - 10_000; await fresh(inbox);
  f.remaining = 300; f.prs.get(551)!.head = "newer551"; inbox.queueChanged();
  assert.equal((await minute(inbox, clock, 1_000)).row(551).headSha, "new0551");
  const searches = f.asked.searches;
  await minute(inbox, clock, 1_000); assert.equal(f.asked.searches, searches, "no search while it waits");
  f.remaining = 4900;
  assert.equal((await minute(inbox, clock, 9_000)).row(551).headSha, "newer551", "a second after the reset");
});

/** The worker's own GitHub client and its counter in front of the fake, so a read can be held before it is sent. */
function counted(dir: string, f: Fake, clock: { now: number }) {
  const inner = github([f]), usage = trackPersistence(dir, new GithubUsage({ now: () => clock.now })), sent = { count: 0, refuse: false };
  const api = httpApi({ usage, now: () => clock.now, base: "https://github.test", accountToken: async () => "invented", request: (async (_url: string, init: { body: string }) => {
    sent.count++;
    const left = { "x-ratelimit-limit": "5000", "x-ratelimit-reset": String((START + 60 * MIN) / 1e3), "x-ratelimit-resource": "graphql" };
    if (sent.refuse) return new Response("{}", { status: 403, headers: { ...left, "x-ratelimit-remaining": "0" } });
    const { query, variables } = JSON.parse(init.body) as { query: string; variables: Record<string, unknown> };
    return new Response(JSON.stringify(await inner.graphqlAs(f.login, query, variables)), { headers: { ...left, "x-ratelimit-remaining": String(f.remaining ?? 4900) } });
  }) as unknown as typeof fetch });
  return { sent, api: { ...api, accounts: async () => [f.login] } };
}
const click = <T>(fn: () => Promise<T>) => withGithub({ priority: "click" }, fn);

test("the-open-pr-outlasts-the-limit: a background read held before it was sent never holds the open page", async t => {
  const f = fake(ME, plain([610, 611]));
  const clock = { now: START }, dir = await tempDir(t, "prs-points-"), { api, sent } = counted(dir, f, clock), inbox = page(dir, api, clock);
  await click(() => fresh(inbox));
  f.remaining = 700; await click(() => minute(inbox, clock));
  clock.now += 11 * MIN; const before = sent.count;
  await inbox.warm();
  assert.equal(sent.count, before, "the worker's counter held it");
  assert.equal(inbox.last()!.error, null, "held is not failed");
  f.prs.get(611)!.head = "new0611";
  const open = await click(() => minute(inbox, clock, 1_000));
  assert.deepEqual([open.row(611).headSha, open.v.waitUntil, open.v.error], ["new0611", null, null]);
  // The same with no list yet: the page reads at once, never a minute of nothing.
  const first = page(await tempDir(t, "prs-points-"), api, clock);
  await first.warm();
  assert.equal((await click(() => minute(first, clock, 1_000))).v.prs.length, 2);
  // GitHub's own refusal still holds everyone until the reset.
  sent.refuse = true; clock.now += 11 * MIN; await click(() => inbox.read({ wait: true, fresh: true }));
  sent.refuse = false; const refused = sent.count;
  assert.ok((await click(() => minute(inbox, clock))).v.waitUntil);
  assert.equal(sent.count, refused, "nothing is sent");
});

test("a row whose threads' authors are the last read's counts as that read's: an action before it is read again", async t => {
  const f = fake(ME, new Map([[620, mine([thread("F1", { last: ME })])], [621, mine([])]]));
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  await fresh(inbox);
  for (const n of [620, 621]) inbox.reviewSent(`${REPO}#${n}`, "comment");
  f.prs.get(620)!.threads[0]!.last = OTHER;
  f.threadReply = () => { throw new Error("GitHub HTTP 502"); };
  assert.equal((await minute(inbox, clock)).row(620).threads.fromOthers, false, "the last read's");
  delete f.threadReply; f.asked.prs = [];
  assert.equal((await minute(inbox, clock, 1_000)).row(620).threads.fromOthers, true);
  assert.deepEqual(f.asked.prs, [[620]], "621 was read whole");
});

test("an answer under way when a PR is read again on its own never replaces the newer one", async t => {
  const f = fake(ME, plain([630, 631]));
  let gate: Promise<void> | null = null, reached!: () => void; const there = new Promise<void>(r => { reached = r; });
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock, { stackTitles: async () => { const g = gate; if (g) { gate = null; reached(); await g; } return new Map(); } });
  await fresh(inbox);
  let go!: () => void; gate = new Promise<void>(r => { go = r; });
  const slow = inbox.read(); await there;
  f.prs.get(630)!.draft = true; inbox.reviewSent(`${REPO}#630`, "comment");
  const now = await minute(inbox, clock, 1_000);
  assert.equal(now.row(630).draft, true);
  go(); const late = await slow;
  assert.equal(late.prs.find(p => p.number === 630)!.draft, false);
  assert.equal(olderView(late, now.v), true);
});

test("an account that left the list is never asked, nor taken for the developer, when a PR is read on its own", async t => {
  const prs = new Map<number, Pr>([[640, { ...mine([]), author: OTHER, review: ME }], [641, { ...mine([]), author: OTHER, on: 640 }]]);
  const gone = fake(OTHER, prs), stays = fake(ME, prs), both = github([gone, stays]);
  let accounts = [OTHER, ME];
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), { ...both, accounts: async () => accounts }, clock);
  await fresh(inbox);
  accounts = [ME];
  assert.equal((await fresh(inbox)).row(640).requested, "you");
  gone.asked.prs = [];
  inbox.reviewSent(`${REPO}#641`, "comment");
  assert.equal((await minute(inbox, clock, 1_000)).row(640).requested, "you");
  assert.deepEqual(gone.asked.prs, []);
});

test("a newer change request on the same commit is never answered by the answer to the one before", async t => {
  const f = fake(ME, new Map([[650, mine([thread("G1", { last: ME })], "CHANGES_REQUESTED")]]));
  const inbox = page(await tempDir(t, "prs-points-"), github([f]));
  assert.equal((await fresh(inbox)).row(650).answered, "replied");
  f.threadReply = () => { throw new Error("GitHub HTTP 502"); };
  f.prs.get(650)!.threads.push(thread("G2"));
  assert.equal((await fresh(inbox)).row(650).answered, "replied", "the same request, one thread not read");
  f.prs.get(650)!.asked = "2026-05-06T09:00:00Z";
  for (const when of ["the first read", "the next"]) assert.equal((await fresh(inbox)).row(650).answered, undefined, when);
});

test("the page's reserve counts the threads' authors too, and a list it holds says until when", async t => {
  const f = fake(ME, new Map(Array.from({ length: 20 }, (_, i) => [660 + i, mine(Array.from({ length: 50 }, (_, k) => thread(`H${i}-${k}`)))])));
  const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), github([f]), clock);
  await fresh(inbox);
  f.remaining = 510; f.points = 0;
  assert.ok((await minute(inbox, clock)).v.waitUntil);
  assert.ok(510 - f.points >= 500, `${510 - f.points} left`);
});

test("a reply from before the change request that stands now doesn't answer it, read well or not", async t => {
  const f = fake(ME, new Map([
    [740, mine([thread("L1", { last: ME, at: "2026-05-06T08:00:00Z" })], "CHANGES_REQUESTED")],
    // One thread of each request, both with the developer's last word: the newer reply answers the newer request.
    [741, mine([thread("L2", { last: ME, at: "2026-05-06T08:00:00Z" }), thread("L3", { last: ME, at: "2026-05-06T09:30:00Z" })], "CHANGES_REQUESTED")],
    [742, mine([thread("L4", { last: ME })], "CHANGES_REQUESTED")],
  ]));
  const inbox = page(await tempDir(t, "prs-points-"), github([f])), answers = async () => { const { row } = await fresh(inbox); return [740, 741, 742].map(n => row(n).answered); };
  assert.deepEqual(await answers(), ["replied", "replied", "replied"]);
  for (const p of f.prs.values()) p.asked = "2026-05-06T09:00:00Z";
  assert.deepEqual(await answers(), [undefined, "replied", "replied"], "742: GitHub gave no time, so as before");
  f.threadReply = () => { throw new Error("GitHub HTTP 502"); };
  assert.deepEqual(await answers(), [undefined, "replied", "replied"], "the last read's replies");
});

const refusing = (f: Fake[], refuse: (account: string | null) => Error | null) => { const inner = github(f); return checkedApi({ ...inner, graphqlAs: async (account: string | null, query: string, variables: Record<string, unknown>) => { const e = refuse(account); if (e) throw e; return inner.graphqlAs(account, query, variables); } }, { ownNodes: true }); };
const heldBack = () => Object.assign(new Error("GitHub API rate limit exceeded"), { rateLimited: true, held: true, resetAt: START + 60 * MIN });

test("one account's read held and the other's failing is a failure, whichever comes first", async t => {
  for (const held of [ME, "fern-work"]) {
    let bad = false;
    const api = refusing([fake(ME, plain([710])), fake("fern-work", plain([711]))], account => !bad ? null : account === held ? heldBack() : new Error("GitHub HTTP 502"));
    const clock = { now: START }, inbox = page(await tempDir(t, "prs-points-"), api, clock);
    await fresh(inbox); bad = true; clock.now += 11 * MIN;
    await assert.rejects(inbox.reviewRequests(), /502/, `${held} held`);
    assert.match(inbox.last()!.error ?? "", /502/);
    assert.equal(inbox.last()!.prs.length, 2, "the rows stay");
  }
});

test("GitLab's error is gone once GitLab answers, also while GitHub is held or waits for its reset", async t => {
  const f = fake(ME, plain([720])); let held = false, down = true;
  const clock = { now: START }, gitlab = { hosts: () => ["gitlab.example.com"], list: async () => { if (down) throw new Error("no answer"); return { login: null, prs: [], bodies: {} }; } };
  const inbox = page(await tempDir(t, "prs-points-"), refusing([f], () => held ? heldBack() : null), clock, { gitlab });
  assert.match((await fresh(inbox)).v.error ?? "", /^GitLab/);
  held = true; down = false; clock.now += 11 * MIN; await inbox.warm();
  assert.equal(inbox.last()!.error, null, "held in the background");
  // The page's own list waits: GitLab is asked all the same, and what it says now is what shows.
  held = false; down = true; f.remaining = 300;
  const low = await fresh(inbox);
  assert.ok(low.v.waitUntil); assert.match(low.v.error ?? "", /^GitLab/);
  down = false; const searches = f.asked.searches;
  const back = await minute(inbox, clock);
  assert.equal(back.v.error, null); assert.ok(back.v.waitUntil); assert.equal(f.asked.searches, searches);
});

test("while GitHub waits, a GitLab host is asked as often as ever: once in ten minutes, once a minute with the page open", async t => {
  for (const login of [null, "fern-lab"]) {
    let held = false, asks = 0, down = false;
    const clock = { now: START }, gitlab = { hosts: () => ["gitlab.example.com"], list: async () => { asks++; if (down) throw new Error("no answer"); return { login, prs: [], bodies: {} }; } };
    const inbox = page(await tempDir(t, "prs-points-"), refusing([fake(ME, plain([730]))], () => held ? heldBack() : null), clock, { gitlab });
    await fresh(inbox);
    held = down = true; clock.now += 11 * MIN; asks = 0;
    // Closed: the warm read, two windows' badges and the ranker, every minute for half an hour.
    for (let i = 0; i < 30; i++) { await inbox.warm(); await inbox.badge(); await inbox.badge(); await inbox.reviewRequests(); clock.now += MIN; }
    assert.equal(asks, 3, `closed, signed in as ${login}`);
    // Open: the page asks every 30 s, the others go on.
    held = false; asks = 0;
    for (let i = 0; i < 20; i++) { await inbox.read({ wait: true }); await inbox.warm(); await inbox.badge(); clock.now += MIN / 2; }
    assert.equal(asks, 10, `open, signed in as ${login}`);
  }
});
