1215. **A row sees every check** (`a-row-sees-every-check`). A Pull requests row reads 50 checks by name, and GitHub's
   counts by state in the same query say whether one past them failed or still runs (`pastPage`,
   `shared/latest-checks.ts`): the row then says failed or running, without that check's name, and never reads as passed
   or ready to merge. A kept description read whose row counts a running check is read again after a minute, as one with
   a named running check is. The counts add no query and no cost, and the page stays at 50: 100 brought a busy
   repository back to GitHub's timeout (invariant 400). What the page holds is subtracted, so a replaced run on it still
   decides nothing (invariant 497); a replaced failure past the page can't be told apart and counts. 2026-12-22: a PR
   with 198 checks and 5 failures showed none. Guarded by `tests/row-checks-past-page.test.ts` ([docs/prs.md](../docs/prs.md)).
