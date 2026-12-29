326. **A PR sits in one section** (`a-pr-sits-in-one-section`). On the Pull requests page every PR the developer is on
   sits in at most one built-in section, the one `sectionOf` (`shared/pr-inbox.ts`) picks from what it needs from them
   (Needs your review, Returned to you, Ready to merge, No reviewers, Waiting on others, Waiting on the author, Drafts,
   Merging and recently merged), and All lists each open one once. The developer's own stack sits whole in its lowest
   open PR's section, base first, unless one is returned; a colleague's PR always sits in its own section, whatever its stack does.
   2026-12-27, Tom, on a colleague's stack of which they had approved the lower ones: "why are these "waiting for author" in our plugin,
   instead of "needs your review" like in graphite?" The ones above still asked for their review, without Approve and left out of the count. Every count (the sections column, the count
   line, the sidebar row's Needs your review, `pr_inbox`) is that section's rows. A custom section is an alias over
   the same rows, never a second home. GitHub gives a PR based on another open PR's branch no review decision, so it takes
   the one its stack lands on (`landed`, the rows of every reader): the stack's PR there needs or got an approval, so this
   one needs one until somebody approved it. That PR not read is unknown, never "No review needed" or "Ready", and keeps
   the Merge that works (2026-12-27, Tom on the same stack: "It needs my review, so it's weird"). Tracked PRs follow the same rule (`landedReview`): each read works out a stacked
   PR's `stackReview` over every PR known, and Home, the panel, the merge plan, the agent tools and wakes read it through
   `mergeBlockers`. It only adds a wait: Graphite's and GitLab's answers and a label queue's joins stay as they were, and
   unknown refuses nothing: the panel may offer Merge on it, while Home and `list_prs` never call it ready. Guarded by `tests/pr-inbox.test.ts`,
   `tests/prs-stacks-in-sections.test.ts`, `tests/pr-stacked-review.test.ts` and `tests/tracked-stacked-review.test.ts`.
