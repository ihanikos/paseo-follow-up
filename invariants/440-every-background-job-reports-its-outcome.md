440. **Follow-up says what it does on its own, in one place** (`every-background-job-reports-its-outcome`,
   `one-tool-reads-the-activity-page`, `a-failure-links-to-its-story`). Every background job Follow-up runs (`JOB_IDS`
   in `shared/activity-page.ts`: PR checks, summaries, AI priority, Compass, the morning round, open pull requests,
   PR statistics, the update check, scheduled task messages, Wait jobs) reports each run to one register
   (`JobRuns`, `server/job-runs.ts`, `job-runs.json`): ok, failed with a one-line reason (no URL, no stack), or held
   (by memory, a GitHub limit, a switch), with when it runs next. A loop that can't say its outcome returns it (Compass's
   `tick` returns the read it ran; the updater's `onChecked`; PR statistics' `onRun`). Follow-up activity
   (`client/activity.tsx`, `followUpActivity`) is one scroll built from the register, the governor, the AI usage model
   and the GitHub view of invariant 439. Its headline ranks problems by impact (a pause of all background work, then a
   GitHub limit used up, then one job failing) and Right now lists them in that order. Agents read the whole page with one
   tool, `activity` (`cost.github` is `follow.github-usage`'s view unchanged), which replaced `github_usage`. A failure
   shown elsewhere links to its story there: Home's hold line "Why →", the Pull requests page's limit or failed-read line
   "See GitHub use →", a failed source in Settings → Connections "History →" and a rolled-back install's "Details →"
   (`ActivityLink`, `client/activity-link.tsx`). Home's header button says "Activity" with its icon and a dot, red while
   a job that is on fails and amber while something is held (`activityTone`, from the read Home already makes).
   2026-12-13: the developer couldn't tell what Follow-up was doing on its own or why it had stopped: the log, the usage
   page and the GitHub counts were three places, and no job said when it last ran. Guarded by
   `tests/activity-page.test.ts`, `tests/activity-links.test.ts` (each link, under the phone's rules), `tests/updater.test.ts`
   and `tests/compass-read.test.ts` ([docs/usage.md](docs/usage.md)).
