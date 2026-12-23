1211. **Merged stays merged** (`merged-stays-merged`). Once Follow-up knows a PR merged, no older read shows it open
   again, on any surface, and no click offers Merge for it. Every read of a PR's status is written by `recordSnapshot`
   (`server/deployment-anchor.ts`), and `supersedes` decides: merged is final, and a read asked before the one on
   record never replaces it, however late it lands, a merged read over a newer merged one too. A record stamped after
   now (the clock stepped back, invariant 309) holds no read back, except that merged stays merged (`Github.remember`
   keeps the same rule for the read later ticks repeat). A merge marks its PRs in every workspace that tracks them
   (`PrActions.markMerged`), the ones a stack merged before it stopped too, and one a workspace hasn't read yet. That mark is not a read (`mergeUnread`):
   the next read, or a Refresh, still brings the merge commit, which the deploy check and after-deploy tasks wait for,
   and only then is the PR final. The Pull requests page keeps the merges it knows over a search that lags, in its
   saved copy too (`PrInbox.merged`), and takes a workspace's merges without a search (`mergedAt`), keeping them when
   that workspace stops tracking the PR. Any other action's done outcome stays on its row until a search asked after
   it landed, by a count of searches (`PrInbox.asks`), never by the clock; a row a read kept from an earlier one (a
   failed account, host or chunk) counts as read when it really was (`Cache.reused`). A row merged from the page keeps
   its place too, reading "Merged", until that search, so the rows under it never jump up at the click. Each of the
   page's replies carries its place in the worker's order (`turn`), and the page drops one older than what it holds
   (`newestPrs`, `client/prs-entry.tsx`), for a refresh, a poll and a click's own read alike. Merge on a PR that
   already merged is done, "#12 was already merged.", never failed, one that merged between the check and the confirm
   too, and Merge on the page says what happened in a
   toast, since it has no Undo. 2026-12-22 (#1195): after a merge the button came back. The merge was recorded only in
   the workspace it was clicked in, and a slower read asked before it wrote "open" back. Guarded by
   `tests/merged-stays-merged.test.ts` (held and lagging reads, two workspaces, a stack that stopped partway, a
   restart, the other actions), `tests/merge-commit-read.test.ts` (the read after a merge) and
   `tests/pr-batch-ack-page.test.ts` (the whole page: the toast, and a late read).
