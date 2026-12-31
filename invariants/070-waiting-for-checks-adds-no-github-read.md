70. **Waiting for checks adds no GitHub read** (`waiting-for-checks-adds-no-github-read`). `tell_me_when` answers
   from the reads Follow-up already makes: a watched PR is due once after its wait began, then at the running-checks
   cadence (`watchedSince`, `shared/poll.ts`), never past the reserve and never for a merged or closed PR, and every
   verdict comes from an engine pass's observations (`CheckWatches.evaluate` after `Engine.run`). A `tell_me_when` wait
   only for an approval, a merge or a deploy makes its PR due once and then leaves its cadence alone, however many days it lasts
   (`CheckWatches.watched`). What no workspace follows is the one exception (`a-wait-follows-nothing`). Measured 2026-11-22:
   Paseo 0.17's own PR watch reads every watched PR every 15 s, 1 point a read for 1-5 PRs and 6 for 25, so a second
   poller would cost ~240-1440 points an hour for PRs Follow-up already reads. That day agents ran ~117 polling loops
   in 24 h (`gh pr checks`, `gh api graphql` every 1-60 s). Guarded by `tests/wait-for-checks.test.ts` and `tests/tell-me-when.test.ts`
   ([docs/wait-for-checks.md](docs/wait-for-checks.md)).
