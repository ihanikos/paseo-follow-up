1533. **An action reads its own PRs again, and a low limit stops the least useful reads first** (`a-press-reads-its-own-stack`,
   `the-open-pr-outlasts-the-limit`). After a sent review, a reply, a resolved thread or an action that changes no PR outside
   its stack (`ALONE`), the Pull requests page's next ask reads those PRs and their stacks by id, for a point or two
   (`PrInbox.touch`, `rereadTouched`), and the whole list keeps its own minute. What changes other PRs too (a merge, a queue,
   a label, another base), a GitLab merge request, a PR the list doesn't have, or a reread that fails, still reads the whole
   list. A reread and a whole read never run beside each other, and an action pressed while one runs is read after it, so an
   older answer never stays over a newer one.
   When an account's points run low, the badge's and the worker's own reads stop first (a fifth left), then the open page's
   list (a tenth left, `PAGE_RESERVE`), which says until when. The PRs opened in the last ten minutes (at most three) and
   those acted on are read all the same, so a review goes on with new commits and checks. A background read that was held
   never makes the list look new, and a whole read an action asked for stays owed until one goes (`Cache.owed`).
   An hour of steady reviewing costs an account at most 1,250 points.
   2026-12-28, the developer's first real review session: every verdict read the whole list again, and under a fifth of
   the limit the whole page stood still.
   Guarded by `tests/pr-page-points.test.ts`.
