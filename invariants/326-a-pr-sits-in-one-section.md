326. **A PR sits in one section** (`a-pr-sits-in-one-section`). On the Pull requests page every PR the developer is on
   sits in at most one built-in section, the one `sectionOf` (`shared/pr-inbox.ts`) picks from what it needs from them
   (Needs your review, Returned to you, Ready to merge, No reviewers, Waiting on others, Waiting on the author, Drafts,
   Merging and recently merged), and All lists each open one once. The developer's own stack sits whole in its lowest
   open PR's section, base first, unless one is returned; a colleague's PR always sits in its own section, whatever its stack does.
   2026-12-27, Tom, on a colleague's stack of which they had approved the lower ones: "why are these "waiting for author" in our plugin,
   instead of "needs your review" like in graphite?" The ones above still asked for their review, without Approve and left out of the count. Every count (the sections column, the count
   line, the sidebar row's Needs your review, `pr_inbox`) is that section's rows. A custom section is an alias over
   the same rows, never a second home. Guarded by `tests/pr-inbox.test.ts` and `tests/prs-stacks-in-sections.test.ts`.
