373. **One review-requested search** (`one-review-requested-search`). The Pull requests page's GraphQL search
   (`server/pr-inbox.ts`) is the only review-requested search Follow-up runs. The ranker, the daily message and
   Settings → Connections' Retry read it through `PrInbox.reviewRequests` (`liveRankSources`' `reviews`): the page's copy
   while under `BADGE_MS` (10 min) old, else that same search once, joined with one in flight (Retry reads fresh).
   With the page's feature off the read is GitHub only, never wakes the page or its badge, and marks its copy partial
   so the page reads again before showing it (never saved, invariant 398). Under the reserve (invariant 60) it answers from the last copy. A failed search throws its own
   error (GitHub off reads as the source off), never "no requests"; an account that fails leaves the others' rows.
   2026-12-09, the developer: fewer GitHub calls matter most; the ranker's own hourly REST search per account ran
   beside the page's. Guarded by `tests/pr-shared-search.test.ts` (an hour of ticks on a fake GitHub, before and after).
