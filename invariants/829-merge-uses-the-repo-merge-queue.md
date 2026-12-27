829. **Merge uses the repository's merge queue** (`merge-uses-the-repo-merge-queue`). On a repository with a merge queue,
   Merge adds to that queue and says so: "Add to merge queue" ("Add 3 to merge queue": the scope stays in the label),
   one click, no confirm. Which queue is one rule (`resolveQueue`, `shared/merge-queue.ts`): the developer's override
   (Settings → Pull requests → How they ship, `set_pr_workflow` `mergeQueue`), then GitHub's own queue
   (`repository.mergeQueue`, reliable), then, on a repository that ships through Graphite, a Graphite queue label found
   among its GitHub labels (a heuristic; Graphite has no public API for its queue settings). Graphite's queue is joined
   by putting its label on the stack's top PR (Graphite's documented path), GitHub's with `enqueuePullRequest`; a
   repository with no queue merges as before. Where a PR stands (`queueState`: "Queued, 3rd", "Merging", "Removed from
   queue: <reason>") comes from the reads Follow-up already makes, with no new polling, and every surface that shows the
   PR says it (the row, the pane head, the hover preview, Needs you). Remove from queue and Fast-track (GitHub only;
   Graphite's opens Graphite) are row-menu items through `ctx.guard` (invariant 489) and `pr_batch` actions (agent
   parity). An earlier action still unconfirmed is re-checked against a fresh read before a new click: one the read
   shows queued or merged settles, one still in doubt says which and since when, with Check, never Retry. 2026-12-15,
   the developer: "make sure that if I have a graphite merge queue turned on, it uses that, maybe even displays it
   somehow". **One route** (`mergeRoute`, `server/pr-actions.ts`): Graphite's label, else the forge (also how GitHub's
   queue is entered, whatever the shipping workflow), else Graphite's merge; the button, the plan, the dispatch, the
   pending line and the confirming check all read it, so a PR that offers "Add to merge queue" is never merged another
   way. A repository whose queue takes a label joins by that label (invariant 1234). GitHub enforces its own queue, so a saved No queue can't turn it off (`resolveQueue`) and a queued merge is never
   recorded as merged. Guarded by `tests/merge-queue.test.ts`.
