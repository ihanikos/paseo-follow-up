1516. **A refresh of the list pays for open threads only** (`a-refresh-pays-for-open-threads-only`). GitHub charges for the
   nodes a query may return, not for those it does, so nothing nested under a PR's lists is asked inside the PRs' own
   read: it takes each review thread's id and whether it is resolved, and who began and last wrote in the unresolved ones
   comes by thread id, a hundred at a time (`threadsByIdQuery`), under the same `pr-page` path. Resolved threads' authors are
   never used: `fromOthers` and whether a change request was answered (`parsePrNode`) read unresolved threads alone.
   Threads GitHub doesn't give, asked twice, keep the authors of the last read; with none known the row keeps whose turn
   it said (`keepTurn`), a change request never reads as answered, and the error line says the list is partly from the
   last read. The next refresh reads everything again, so nothing of a failed read stays.
   An hour of steady reviewing with 140 PRs costs an account at most 1,500 of its 5,000 points. The test prices it from
   the queries' own text by GitHub's rule, so a larger `first:` or a new nested list turns it red.
   2026-12-28, the developer's first real review session: a refresh cost about 1.1 points per PR, 20 of every 22 for
   those authors, and every verdict started one, so after an hour the list stood still until GitHub's reset.
   Guarded by `tests/pr-page-points.test.ts`.
