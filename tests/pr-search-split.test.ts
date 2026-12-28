// Invariant 400 `a-heavy-account-never-times-out`. 2026-12-10, on 2.8.0-beta.1: the larger account's page search (about
// 100 PRs with their checks, threads and reviews in one search request) ran into GitHub's 10 s GraphQL timeout (HTTP
// 502/504 at about 11 s) about every other read, and its rows dropped. The ids-only search took about 1.3 s. Every
// string and number here is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { tempDir, trackPersistence } from "./support/store-temp-dir";
import { checkedApi } from "./support/checked-graphql";
import { PrInbox, DETAIL_CHUNK, type PrInboxDeps } from "../server/pr-inbox";

const NOW = Date.parse("2026-05-06T10:00:00Z");
const REPO = "birch-co/web";
const pr = (n: number) => ({
  id: `PR_${n}`, number: n, title: `Change ${n}`, url: `https://github.com/${REPO}/pull/${n}`, state: "OPEN", isDraft: false, updatedAt: "2026-05-06T08:00:00Z",
  additions: 1, deletions: 1, changedFiles: 1, baseRefName: "main", headRefName: `b${n}`, headRefOid: "abc1234", author: { login: "fern-dev", name: "Fern" },
  repository: { nameWithOwner: REPO, viewerPermission: "WRITE" }, reviewDecision: "REVIEW_REQUIRED", mergeStateStatus: "BLOCKED", mergeable: "MERGEABLE",
  isInMergeQueue: false, autoMergeRequest: null, commits: { nodes: [] }, reviewRequests: { nodes: [] }, latestReviews: { nodes: [] }, reviewThreads: { totalCount: 0, nodes: [] }, labels: { nodes: [] },
});
const timeout = () => Object.assign(new Error("GitHub HTTP 502"), { status: 502 });

/**
 * GitHub as the heavy account saw it: a search that carries the PRs' own fields times out; an ids-only search and a
 * nodes(ids:) read of at most DETAIL_CHUNK PRs answer. `failIds` fails the chunk holding any of those ids.
 */
function github(o: { count: number; remaining?: number; failIds?: Set<string>; asked?: { search: number; chunks: number[] } }) {
  const all = Array.from({ length: o.count }, (_, i) => pr(100 + i));
  return checkedApi({
    accounts: async () => ["fern-dev"],
    graphqlAs: async (_account: string | null, query: string, variables: Record<string, unknown>) => {
      const rateLimit = { cost: 1, remaining: o.remaining ?? 4900, limit: 5000, resetAt: "2026-05-06T11:00:00Z" };
      if (/\bnodes\(ids:/.test(query)) {
        const ids = variables.ids as string[];
        o.asked?.chunks.push(ids.length);
        if (ids.length > DETAIL_CHUNK || ids.some(id => o.failIds?.has(id))) throw timeout();
        return { data: { rateLimit, nodes: ids.map(id => all.find(p => p.id === id) ?? null) } };
      }
      if (/\bsearch\(/.test(query)) {
        o.asked && o.asked.search++;
        if (/statusCheckRollup|reviewThreads/.test(query)) throw timeout();
        const ids = all.map(p => ({ id: p.id, number: p.number, repository: { nameWithOwner: REPO } }));
        return { data: { viewer: { login: "fern-dev" }, rateLimit, open: { nodes: ids }, merged: { nodes: [] }, requested: { nodes: [] } } };
      }
      throw new Error("unexpected query");
    },
  }, { ownNodes: true });
}
const page = (dir: string, api: PrInboxDeps["api"]) => trackPersistence(dir, new PrInbox({ dir, now: () => NOW, on: () => true, workspaceOf: async () => null,
  repoApi: checkedApi({ graphql: async () => ({}) }), api, act: async () => ({ state: "submitted", result: "ok" }) }));

test("a heavy account never times out: the search asks ids only, then every PR's fields by id in chunks", async t => {
  const dir = await tempDir(t, "prs-split-");
  const asked = { search: 0, chunks: [] as number[] };
  const v = await page(dir, github({ count: 95, asked })).read({ wait: true });
  assert.equal(v.error, null);
  assert.equal(v.prs.length, 95, "every PR, none dropped");
  assert.equal(asked.search, 1);
  assert.ok(asked.chunks.every(n => n <= DETAIL_CHUNK) && asked.chunks.reduce((a, b) => a + b, 0) === 95, "each PR read once, in chunks");
});

test("a failed chunk keeps its PRs' rows from the last read and says so in one line", async t => {
  const dir = await tempDir(t, "prs-split-");
  const inbox = page(dir, github({ count: 45 }));
  await inbox.read({ wait: true });
  const flaky = page(dir, github({ count: 45, failIds: new Set(["PR_101"]) }));
  // The same worker reads again with one chunk failing (twice: its retry too).
  (inbox as unknown as { d: PrInboxDeps }).d.api = (flaky as unknown as { d: PrInboxDeps }).d.api;
  const v = await inbox.read({ wait: true, fresh: true });
  assert.equal(v.prs.length, 45, "no row vanishes");
  assert.match(v.error ?? "", /from the last read/);
  assert.equal((v.error ?? "").split("\n").length, 1);
});

test("a low budget reads no PR fields: the rows stay as last read until GitHub's reset", async t => {
  const dir = await tempDir(t, "prs-split-");
  const inbox = page(dir, github({ count: 30 }));
  await inbox.read({ wait: true });
  const asked = { search: 0, chunks: [] as number[] };
  (inbox as unknown as { d: PrInboxDeps }).d.api = github({ count: 30, remaining: 400, asked });
  const v = await inbox.read({ wait: true, fresh: true });
  assert.deepEqual(asked.chunks, [], "under the open page's reserve (a tenth, invariant 1516.2): no chunk read");
  assert.equal(v.prs.length, 30, "the rows stay");
  assert.ok(v.waitUntil, "and the page says until when");
});
