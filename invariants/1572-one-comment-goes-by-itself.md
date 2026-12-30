1572. **One comment goes by itself, once, and nothing goes with it unseen** (`one-comment-goes-by-itself`). A comment on code, on the
   description or one of its images, and a reply in a thread, can be sent to GitHub alone: Send now in its box, under it while it
   waits, or `pr_review`'s `send`, planned and confirmed. No verdict goes with it and nothing else of the review. It is held 8
   seconds for Undo and takes a held review's own path (invariant 1442): on disk before GitHub is asked, looked for there when no
   answer came, never sent twice, and back with GitHub's reason when it is refused, said once, in its own line. While it is on its way it can't be edited or
   deleted, and a review finished, sent or discarded meanwhile leaves it alone (`left`), also when it was taken back after that review was
   finished. Two writes never run at once, a Submit from the review box included (`inLine`): GitHub has room for one open review.
   A send that goes on in a review another one left open there settles that one first (`takeOver`: still open, so it didn't go), and what
   GitHub was asked to add in one review is kept when another went (`stillOpen`): or a comment would be taken for sent, or go twice.
   With a review of the developer's open on GitHub nothing is added to it: GitHub refuses a comment beside it, and takes a reply into it without a word,
   where nobody would see it (measured 2026-12-28). Send all then sends both, after a box that says how many wait there.
   What isn't sent is said where the developer can't miss it: a bar at the bottom of the open pull request, in a review session and on its own
   page, gone at zero, never over the last line of code. Asked 2026-12-28: "add to the review page that when I write a comment, it can be sent, submitted
   straight away as a reply" and "make a kind of pop-up at the bottom that really shows you: you have comments that aren't submitted".
   Every save of the review changes it as it is at that moment, never as it was before a read: one that went meanwhile doesn't come back
   (`put`, server/pr-review.ts). Send now sends the comment it was pressed on, whatever others say the same words, and its key works only where
   its button is (`SendScope`): on GitLab the worker refuses it before anything is kept. The bar's Send opens the box when more than its comments
   would go, such as saved words, and never counts right after a move, as a verdict's button.
   Guarded by `tests/send-one-comment.test.ts` (random orders with lost answers and restarts) and `tests/send-now-screen.test.ts`.
