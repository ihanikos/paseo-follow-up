1304. **GitHub's sign-in finishes in Settings, and never replaces a login that works** (`github-sign-in-finishes-in-settings`).
   While this computer has no GitHub login that works, Settings → Connections signs it in: one press, GitHub's one-time
   code with Copy, GitHub's own page, and a tick when GitHub answers. Nothing runs before the press. It is offered only
   when there is no login, or GitHub itself refused every one of them (a 401); no answer is not a refusal, and with a
   `GH_TOKEN` set it only says what to do. gh does the signing in: it asks for its least access, keeps the token, keeps its other accounts and leaves git's
   settings alone. No token reaches Follow-up's answers, files or logs, and no agent can press it or read the code.
   2026-12-26: a gh that gives no token (a locked keyring, its time limit) is no answer either, for any of the accounts:
   the row then says to unlock the keyring, or, when Paseo can't reach one, what to do instead, with Check again and no
   Sign in. Setup's GitHub row says the same. A gh that ends at once is signed out only when its `hosts.yml`
   names no account. Setup asks every account before it says pull requests aren't read. A sign-in made in a terminal while
   the code waits isn't written over: ours stops, unless GitHub said yes in the second or so before that is seen. The code stays off the computer's
   clipboard, but for a gh that doesn't say its version.
   2026-12-23, after Tom's "Why does it take me to the assistant at all?" (2026-12-22): turning GitHub on meant a
   terminal on the computer running Paseo, and a login that ran out looked like PRs that couldn't be read. Guarded by
   `tests/github-signin.test.ts` (with the real gh against an invented GitHub).
