394. **Whose PRs never depend on the active gh account** (`whose-prs-never-depend-on-the-active-gh-account`). No
   GitHub read or write follows whichever account `gh auth switch` last made active. The Pull requests page (and the
   review requests that share its search) searches as every signed-in account; an account whose search fails keeps
   its rows and login from its last answer and the page says part of it is from the last read; a `gh auth status`
   that lists no account is not an answer (the last list stands, or the read fails keeping its rows), and the one
   ambient search (`[null]`) happens only with an explicit token. A repository owner the account map doesn't name,
   with several accounts signed in, is read as them in a fixed order (`ownerOrder`: the login equal to the owner, then
   by name; accounts only Follow-up uses always last, invariant 1404), the first that can see a repository kept for that repository, the owner's last one only the first guess for the
   next; a kept account that is denied heals (the others are asked in order, at most once per `PIN_REPROBE_MS`). A write
   (gh CLI, thread replies, reviews, issues) goes out once, as the first in order that can see the repository
   (`settle`, `tokenFor`, `ghWriteEnvironment`): GitHub is asked first when the reads only guessed, and nothing is sent
   while it can't be told, unless this process settled the repository before: then that account stands. Onboarding's GitHub check names every account. 2026-12-10, on 2.8.0-beta.0: the page
   showed another account's PRs from one read to the next; a failed account's rows vanished and an empty status fell
   back to the active account. 2026-12-25: one account was kept for a whole owner, so with two that see different
   repositories of it a read failed for up to 10 minutes, and a write could go out as the wrong person. Guarded by
   `tests/gh-account-independent.test.ts` (the active account flips under each reader) and
   `tests/github-account-per-repository.test.ts`. Not covered: `viewerDidAuthor` (a workspace PR's `mine`, a thread's `own`) is relative to the account that
   read the repository, so a PR by your other account reads as someone else's there.
