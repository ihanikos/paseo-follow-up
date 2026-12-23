476. **Rerun failed checks is one action** (`rerun-failed-checks-is-one-action`). Rerunning a PR's failed checks is
   built once and every surface draws it: the Pull requests page (the pane's Checks block, the row menu and the batch
   bar's Rerun checks N, through `pr_batch` `rerun_checks`), the workspace PR sheet and reader (Home's pane and the side
   panel, beside the red check line: `RerunChecksButton`, `client/check-actions.tsx`), and Needs you's card about a
   tracked PR whose checks fail (`useRerun`, drawn from the PR's live snapshot, so nothing new is stored on the brief and
   it leaves the card when the checks pass). Agents call `rerun_checks` (tracked PRs by key) or `pr_batch` `rerun_checks`,
   each a dry run and a confirm, audited like the other PR actions. One rule offers it (`rerunBlock`,
   `shared/rerun-checks.ts`: open, on GitHub, a known head, a failing check, and write access where the read knows it),
   and one server path runs it (`PrActions.rerunChecks`, `server/pr-actions.ts`), which asks the rule again, shares a
   click in flight and answers a second click at the same head inside `RERUN_HOLD_MS` from the first, with no second
   request. Its GitHub calls (`Github.rerunFailed`) are one read of the head's latest check runs, then GitHub Actions'
   rerun-failed-jobs once per failed workflow run and a check-suite rerequest once per other app's failed suite; a commit
   status has no rerun on GitHub, so the result names it ("rerun it where it runs"); only a name that no check run on
   the head has is one, so a check already running again or passed is never called that. When that leaves nothing to
   rerun, the result is a failure that says so, never "Checks rerunning" (2026-12-22: a status past the checks a row
   reads). Every request is counted under PR actions at its caller's priority (invariant 439: a click is a click, an
   agent's call the agent's). On GitLab it is
   the head pipeline's retry (`Gitlab.retryPipeline`, `server/gitlab.ts`): one read of the MR, then `POST
   …/pipelines/:id/retry` through glab, pinned to the head the developer saw (a push since, or no pipeline on the head,
   retries nothing) and counted against the host's own pace, with no call during its pause. 2026-12-15 (the PR actions audit, Q3): rerunning a failed check meant
   leaving Follow-up for GitHub from every surface. Q2 of the same audit: the page's pane offers Add to repairs beside a
   tracked PR's failing optional check (`optionalChecks` on the row, invariant 222), the same button as the sheet's
   (`AddCheckToRepairs`). 2026-12-15, the follow-up to #803: GitLab merge requests retry their head pipeline. Guarded
   by `tests/rerun-checks.test.ts` and `tests/gitlab-writes.test.ts`.
