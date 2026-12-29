1442. **A held review goes once, to the commit seen, or comes back with its words** (`a-held-review-goes-once`). A review
   finished in a review session waits 8 seconds in the worker (`HeldReviews`, `server/held-reviews.ts`), and Undo in
   that time means it never went. The page has no part in the wait: closing the app, leaving or a plugin reload sends it
   once. Any verdict is only for the commit the developer saw; a push since sends nothing, and it never goes in an unsent review started on GitHub on an older commit, since GitHub
   sets a review's commit when it is started. What can't be sent comes back
   with why, and its words stay the PR's unsent review until GitHub has them. Never twice: `sending` is on disk before
   the first write, and a send nobody saw the end of is looked up on GitHub before anything else happens to it, 12 seconds
   later (GitHub works on a request for up to 10). Only this very review counts as sent (its verdict, words and commit, or
   its own pending review, newer than what was there before): a reply on a thread is a review too. When something newer is
   there but not this one, nobody can tell, so it comes back saying that, and its words are never deleted. Until it settles nothing else reviews that PR (batch Approve skips it).
   2026-12-27, Tom, on reviewing many PRs: "when submitting a review, it goes straight to the next one"; a wrong press
   is likely then, and GitHub can't take a review back. Known gap: a worker killed between GitHub taking one comment on
   the description and that comment's mark can add that comment twice, never the review; and a request GitHub finishes
   after more than 12 seconds isn't seen. Guarded by `tests/held-reviews.test.ts`.
