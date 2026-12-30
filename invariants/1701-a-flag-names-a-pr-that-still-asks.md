1701. **A flag names a PR that still asks** (`a-flag-names-a-pr-that-still-asks`). An agent has one "Add reviewers", one
   "Fix checks" and one "Review" flag for all of its PRs, and each names one of them. The flag keeps every PR fact it stands
   for (`keys` in `shared/inbox.ts`). When the one it names ends (reviewers asked, checks green, merged), it moves to another
   of its facts that still holds, and goes when none does (`standingFlag`); Follow-up's own card goes with its own PR's fact
   (`endedCardKinds`). A PR the developer was already done with doesn't come back that way. A flag from an older version,
   which can't say what else it stood for, moves to any PR that asks: a lost ask costs more than an extra row. An agent whose
   PRs were all taken over by another agent holds no fact, so its flags go (`liveFacts`). A PR that couldn't be read still
   withdraws nothing. 2026-12-30: "Add reviewers" named a PR hours after it had its reviewers, because the check only asked
   whether any PR of that agent needs some. Guarded by `tests/a-flag-names-a-pr-that-still-asks.test.ts` and
   `factFlagViolations`.
