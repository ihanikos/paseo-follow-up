1425. **A person sets whom a line answers** (`a-person-sets-who-a-line-answers`). Who the Telegram and Slack lines answer is
   set in Settings → Connections, and nowhere else. `telegram_act` has no `pair`; `slack_act` has no `user`, no `code`
   and no `user` on `connect`. An agent can still connect a bot or an app from a secret's file, remove somebody and
   disconnect; the first one-time code then opens by itself in Settings, for Telegram as for Slack. The code, its link and
   the words with it never reach an agent: every answer of the four tools (a read, a dry run's `before`, a confirm's
   result) goes through `lineSeen`, which says that a code is open and where a person sees it. A new way to say whom a line
   answers is Settings' alone, and an exception to the rule that an agent can do what a person can (`agent-parity`).
   Asked on 2026-12-27: "Who the line answers is now set only in Settings."
   Guarded by `tests/line-person-only-in-settings.test.ts`.
