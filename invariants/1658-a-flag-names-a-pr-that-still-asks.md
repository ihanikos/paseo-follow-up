1658. **A flag names a PR that still asks** (`a-flag-names-a-pr-that-still-asks`). An agent has one "Add reviewers", one
   "Fix checks" and one "Review" flag for all of its PRs, and each names one of them (`key` in `shared/inbox.ts`). When the
   fact it names ends (reviewers asked, checks green, merged), or its agent is on it, the flag moves to any other PR of that
   agent that still asks, and goes when none does (`standingFlag`). It never waits for a new event: a fact can have been told
   without a flag, while its agent was on it or before it ended and came back. Left out is only what the developer was done
   with (Done, or their message), until that fact ends or changes; Undo takes it back (`:done` beside it in `notified`).
   A PR that is away, with another agent or on a workspace not followed, keeps that mark. Undo of one row and of several at
   once clear it the same way (`notDone`). Missing reviewers have no newer key to come back under, so once a PR done with has
   its reviewers, asking again is news.
   Follow-up's own card goes with its own PR's fact (`endedCardKinds`). An agent whose PRs were all taken over by another
   agent holds no fact, so its flags go (`liveFacts`), and flag again when a PR comes back. A PR that couldn't be read still
   withdraws nothing. 2026-12-30: "Add reviewers" named a PR hours after it had its reviewers, because the check only asked
   whether any PR of that agent needs some. Guarded by `tests/a-flag-names-a-pr-that-still-asks.test.ts` and
   `factFlagViolations`.
