400. **A heavy account's page search never times out** (`a-heavy-account-never-times-out`). The Pull requests page
   reads each account in two steps (`PrInbox.readAccount`): a search that asks ids only (1 point), then each PR's own
   fields (checks, threads, reviews) by id, `nodes(ids:)` in chunks of at most `DETAIL_CHUNK` (20), in parallel, each
   retried once (`detailsQuery`). A chunk that still fails keeps its PRs' rows from the account's last read, and the
   page's error line says in one line that they are partly from the last read; no row vanishes. Before any chunk, the
   search's own `rateLimit` decides: under the reserve (invariant 60's 20 %, the open page's 10 %, invariant 1533, less three points per chunk) no chunk is read,
   every row stays as last read and the page waits until GitHub's reset, so the page never drains an account the
   developer's own `gh` needs. A read costs about 2 points per 20 PRs (invariant 1516; a point per PR before): one
   search asked first:100 and first:30 whatever came back (138 points). 2026-12-10 (2.8.0-beta.1 live QA): the larger account's one search ran into
   GitHub's 10 s GraphQL timeout (HTTP 502/504 at about 11 s) about every other read and its rows dropped; the ids-only
   search took about 1.3 s. Measured on the smaller account: 63 points a read (138 before), 4.5-6.9 s, slowest chunk
   4.9 s, 0 of 9 chunks failed. Test stubs that answer the search with whole PRs get their `nodes(ids:)` reads from it
   (`scripts/split-search-stub.mjs`, through `checkedApi`). A list saved before the split (invariant 398) has no node
   ids, so a PR's last node is found by its key too. A PR with more than 50 review
   threads gets the rest in requests of its own, by its id, a hundred threads each (`restThreadsQuery`, a point; none for
   any other PR), so its resolved count and its section see every thread; when one fails, or 2,000 threads are read and
   more remain, the threads not read are the last read's, the error line says so, and after a failed page the row counts as that read's
   (invariant 1533). After a failed page the PR's own page keeps the counts its row
   had and reads again a minute later at the earliest; at the limit it doesn't, nor does the list: such a PR is never read
   more often than another. An answer to a change request that needs no thread (a push, a re-request) stays on the PR's own page
   either way; "replied" stays only from the row before, for that same change request.
   In the list, "replied" needs every thread, read now or by the last read.
   Guarded by `tests/pr-search-split.test.ts` and `tests/pr-threads-whole.test.ts`.
