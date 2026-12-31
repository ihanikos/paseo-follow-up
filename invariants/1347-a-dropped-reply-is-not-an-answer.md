1347. **A dropped reply is not an answer.** (`a-dropped-reply-is-not-an-answer`) Applying an update reloads plugins, which can
   drop the installer's connection after Paseo did what it was asked. The installer (`server/update-watchdog.mjs`) then
   reads Paseo's plugin list and goes by the version that runs: the new one is watched for its full time and rolled back
   like any other, the old one still there after `LOAD_TIMEOUT_MS` is a failed update with the reason, and a Paseo that
   answers nothing goes to the watch first, never straight to "failed". The same holds for a rollback, and for the remove and install of
   the switch from Paseo's plugin list (`step`): neither runs twice when the first one happened, and a
   Paseo that is restarting is waited for, up to `RECONNECT_MS`. 2026-12-24: a lost reply
   was logged as a failed update while the new version ran, with no watch and no rollback. A report's Last update line
   carries the stored reason up to the first word that could be a path, a host or a credential (`reasonForReport`,
   `server/report-reason.ts`). Guarded by `tests/a-dropped-reply-is-not-an-answer.test.ts`.
