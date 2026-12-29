1031. **A PR pays only for its own client bytes** (`a-pr-pays-only-for-its-own-bytes`). On a PR run,
   `tests/client-bundle-size.test.ts` builds the compiled client twice on the same runner, the merge ref and its first
   parent (the base as it is now, built from that commit's own `scripts/build-client.mjs`), and fails only when the PR
   grows it more than `GROWTH_ALLOWANCE` (`scripts/client-size.mjs`) plus what the reason files the PR itself adds
   under `tests/client-growth/` cover (`raw:` and `gzip:` lines and a sentence of why; one file per PR, so no two PRs
   edit the same line, and a merged file never covers a later PR). The whole client answers to one budget for a release,
   `scripts/client-budget.json`: on a merge train, on a push to main or `release/**` and at publish (below).
   2026-12-17: the check was one absolute cap every
   PR measured against a moving main; two PRs that grew the client little each failed by about 1 KB once others merged,
   and the cap line was edited by many open PRs at once ("a PR should fail only for its own growth"). Guarded by
   `tests/client-bundle-size.test.ts` (two PRs that each fit their own growth pass in either order where the old cap
   failed the second; growth past the allowance fails with the reason file to add).
   2026-12-29: **the whole client is the merge train's to answer for, never one PR's.** A PR inside its own growth passes, also
   when main stands at its budget; the check then says so as a note. The budget is one number for a whole release, the
   captain's: a PR that changes it fails unless it is a merge train (a `train/` branch of this repository, also with one PR or none
   in it). Before a train is built, `npm run check:client-cap -- --train <PR numbers>` (`scripts/check-client-cap.mjs`,
   `judgePlannedTrain`) says what each PR grows alone and whether all of them together fit. A run by hand on a branch compares
   with where the branch left origin/main, so it says what the PR's check will; a detached checkout (a merge gate's result) answers
   to the budget. From 2026-12-20 on a PR's merged tree answered to it too: main stood at its limit, 27 of 31 red
   size checks were PRs inside their own growth, and 27 commits in one week changed nothing but the number.
   Still so since 2026-12-20: a train whose merged tree is over fails (one passed on growth alone and main went over, 758,653
   against 755,356), and a release checks the exact commit it will tag before it tags or pushes (the v2.10.0-beta.0
   publish failed after its tag was pushed, burning the tag). Guarded by `tests/client-bundle-size.test.ts` (the same tree passes as a
   PR and fails as a train; a PR or a fork that changes the budget fails; a planned train gives the built one's
   total, conflicts named).
   2026-12-21: **a merge train is judged per member.** A train PR (its head's first-parent history since the base merges
   two or more PRs, "Merge pull request #N" or "Merge #N", `trainMembers`) that is over the allowance as one sum is
   judged again member by member: each member alone, its head merged onto the train's base (`git merge-tree`), against
   its own `GROWTH_ALLOWANCE` plus the reason files it adds, and what is left (the train's own commits and what the
   members cost only together) against one allowance plus the reason files no sized member added. The budget still judges
   the merged tree. Never a member's step over the train as it stood: a step depends on what
   merged before it, so train 2.10-w10 passed or failed by its merge order with one final tree. Members that share
   commits (a stack) are merged onto the base together and judged as one, with an allowance each; a member that conflicts
   alone, or doesn't build without the others, is named and answers with the remainder, which gets its allowance too. A
   lower PR whose head is already inside an upper one leaves no merge of its own, so a stack merges bottom first; top
   first, the whole stack counts as the upper PR's, with one allowance.
   Only a PR from this repository (head repo == base repo, from the event at `GITHUB_EVENT_PATH`) whose head branch
   starts with `train/` is judged per member (`trainAllowed`), or a local `CLIENT_SIZE_BASE` run: any branch can write
   "Merge #N" subjects, and a fork with five made-up merges would earn five allowances. Anything else is one sum, as
   before. Before, trains W1, W4 and W8 each needed a
   `tests/client-growth/train-*.md` file though every member fit its own allowance. Guarded by
   `tests/client-bundle-size.test.ts` (written first: a 2-member train inside each allowance but over as one sum passes;
   one member over its own allowance fails and the train's own file can't cover it; the budget still fails; the members
   read from a made-up git train; a fork's or a non-`train/` branch's made-up merges are one sum and fail;
   the same members in different orders, a stack among them, get the same verdict and the same words).
