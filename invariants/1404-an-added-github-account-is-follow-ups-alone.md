1404. **An added GitHub account is Follow-up's alone, and the computer's gh answers as before** (`an-added-github-account-is-follow-ups-alone`).
   Settings → Connections → GitHub adds another account in a gh folder of Follow-up's own; it never joins the computer's
   gh, and its token is asked of gh each time, never kept. gh's keyring has one entry all its folders share, which a
   sign-in or sign-out in ours changes, so right after each `gh auth switch` to the account active on the computer then
   runs in the computer's own folder. What is still to do is on disk until every
   folder is settled and that switch worked, so gh failing, gh not answering and a stopped worker end the same way (the
   table in docs/prs.md); no answer, or a config gh can't read, is never "no account". A switch that fails is said with the exact command. Nothing starts with a gh before 2.75.0, a token set for Paseo,
   or an active account gh has no token for. An added account comes after all of the
   computer's, also for an owner of its name, so nothing is written as it that one of those could write. An account the computer has is not added, and removing ours never signs it
   out there or takes git's saved login. While gh gives neither our login nor that of the account active on the computer, nothing is signed out: it would report success and leave ours
   behind. With no account active there, or its login in gh's file, that can't be told from a login that is gone, so Remove goes on (known limits in docs/prs.md). 2026-12-25, Tom: add another account without touching the computer's own gh. Guarded by
   `tests/github-add-account-steps.test.ts` (every step against every failure) and `tests/github-add-account.test.ts` (the real gh on a keyring of its own, tokens compared as hashes).
