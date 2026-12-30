1624. **Answers wait on one card** (`answers-wait-on-one-card`). What an agent answers on the review comments of the
   developer's own pull request goes out only when they picked that agents reply, when their own message or their press
   on Start asked for it, or when they press the card that shows it. Their message covers no comment written after they pressed Send. Until then it is kept on disk
   (`server/pr-answers.ts`), and each pull request has one card at a time, when the turn ends or ten minutes after the
   last answer, with every answer whole. A press reads all its threads again in one request and sends exactly the ones
   on that card that still fit; the next card says how many didn't go, which and why. Its row says the pull request and how many. A read that fails sends nothing.
   "Not sent" is said only when GitHub refused it and it isn't in the thread; else nobody knows, it is never sent again by itself,
   and from two minutes later a fresh read of the thread says whether it went, so it never blocks another answer. What doesn't fit comes on the next card, never cut. Nobody having picked
   counts as asking. The texts are gone once they were sent, turned down, or the pull request closed, and are never in a
   log; a dismissed card keeps them for the minute its Undo has. An answer the agent changed after the press isn't sent, and a
   message that asks for answers resolves each thread once. Asked on 2026-12-29: "if the PR workflow allows the agent to do it himself, sure,
   but if not, he needs the user to explicitly allow him to".
   Guarded by `tests/answers-wait-on-one-card.test.ts` and `tests/review-comments.test.ts`.
