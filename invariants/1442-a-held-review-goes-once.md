1442. **A held review goes once, to the commit seen, or comes back with its words** (`a-held-review-goes-once`). A review
   finished in a review session waits 8 seconds in the worker (`HeldReviews`, `server/held-reviews.ts`), and Undo in
   that time means it never went. The page has no part in the wait: closing the app, leaving or a plugin reload sends it
   once. Any verdict is only for the commit the developer saw; a push since sends nothing. What can't be sent comes back
   with why, and its words stay the PR's unsent review until GitHub has them. Never twice: `sending` is on disk before
   the first write, with the developer's newest review there, and a send nobody saw the end of is looked up on GitHub
   before anything else happens to it. Until it settles nothing else reviews that PR (batch Approve skips it).
   2026-12-27, Tom, on reviewing many PRs: "when submitting a review, it goes straight to the next one"; a wrong press
   is likely then, and GitHub can't take a review back. Known gap: a worker killed between GitHub taking one comment on
   the description and that comment's mark can add that comment twice, never the review. Guarded by `tests/held-reviews.test.ts`.
