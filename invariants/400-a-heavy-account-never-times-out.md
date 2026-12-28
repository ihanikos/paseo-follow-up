400. **A heavy account's page search never times out** (`a-heavy-account-never-times-out`). The Pull requests page
   reads each account in two steps (`PrInbox.readAccount`): a search that asks ids only (1 point), then each PR's own
   fields (checks, threads, reviews) by id, `nodes(ids:)` in chunks of at most `DETAIL_CHUNK` (20), in parallel, each
   retried once (`detailsQuery`). A chunk that still fails keeps its PRs' rows from the account's last read, and the
   page's error line says in one line that they are partly from the last read; no row vanishes. Before any chunk, the
   search's own `rateLimit` decides: under the reserve (invariant 60's 20 %, less a point per chunk) no chunk is read,
   every row stays as last read and the page waits until GitHub's reset, so the page never drains an account the
   developer's own `gh` needs. A read costs what it reads, about a point per PR: one search asked first:100 and first:30
   whatever came back (138 points). 2026-12-10 (2.8.0-beta.1 live QA): the larger account's one search ran into
   GitHub's 10 s GraphQL timeout (HTTP 502/504 at about 11 s) about every other read and its rows dropped; the ids-only
   search took about 1.3 s. Measured on the smaller account: 63 points a read (138 before), 4.5-6.9 s, slowest chunk
   4.9 s, 0 of 9 chunks failed. Test stubs that answer the search with whole PRs get their `nodes(ids:)` reads from it
   (`scripts/split-search-stub.mjs`, through `checkedApi`). A list saved before the split (invariant 398) has no node
   ids, so a PR's last node is found by its key too. A PR with more than 50 review
   threads gets the rest in requests of its own, by its id, 50 threads each (a point, measured 2026-12-28; none for
   any other PR), so its resolved count and its section see every thread; when one fails, the PR keeps its last whole
   read's threads. Guarded by `tests/pr-search-split.test.ts` and `tests/pr-threads-whole.test.ts`.
