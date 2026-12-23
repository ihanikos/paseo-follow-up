1204. **A PR is read whole, and one that can't be never spins** (`an-unread-pr-never-spins`). An open PR's checks and
   review threads are read to their last page, whatever their number (`Github.readRest`, one query a page for every PR
   of a repository with more); pages of two different heads are never mixed. Merged and closed are final whatever the
   read was missing, on GitHub, GitLab and Forgejo. A GitHub or GitLab read that fails or comes back incomplete is
   retried on the next tick, then after twice as long each time up to `UNREAD_MAX_MS` (5 minutes; `unreadPace`,
   `shared/poll.ts`), in a busy workspace too; only a Refresh, a foreground read and an agent's new wait go at once, and
   a rate limit isn't a failed read. Whoever waits hears it: `wait_for_checks` reports merged from any read,
   ends `unread` after `WATCH_UNREAD_MS` (10 minutes) with no working read, and never says checks are running when no
   read showed it. It never says more than a read showed: a head has been quiet only up to the last read that worked, so
   "all checks passed" (and every other verdict that waits for quiet) never comes from an old read while newer ones fail
   or wait for the rate limit; and "closed" ends a wait only from a check made after the wait began, since a closed PR
   can be reopened (one check per wait, `recheckClosed`). A new reader of a paged list follows it to the end or says what it left out; it never treats a
   further page as "try again". 2026-12-22, a bug report: PRs with more than 100 checks never counted as read, so each
   was read in full every 15 s, merged ones too, until the account's GitHub budget reached the reserve, and agents
   waiting on them heard nothing until the time limit. Guarded by `tests/unread-prs.test.ts`
   ([docs/prs.md](../docs/prs.md), [docs/wait-for-checks.md](../docs/wait-for-checks.md)).
