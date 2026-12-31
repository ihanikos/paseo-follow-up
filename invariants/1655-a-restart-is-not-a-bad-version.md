1655. **A restart is not a bad version.** (`a-restart-is-not-a-bad-version`) After an update, and after the move to a new plugin
   id, the watch (`server/update-watchdog.mjs`) counts Paseo's silence from its last answer (`silence`) and the time a
   plugin has to be listed and report in from when Paseo came back (`probation`'s `backAt`), never from the update.
   Going back needs Paseo, so one long silence only waits: back again, its answer decides; gone for good, the watch ends
   and nothing marks the version as bad. After a second long silence it goes back, and a version that never starts, fails to load
   or reports an error still goes back in time; restarts without end don't stretch the watch without end
   (a silence that begins after minute 14 gives no new two minutes to load; one that began before does, however late it ends). 2026-12-30:
   Paseo was restarted a few minutes after an update, and the first look without an answer began going back. The running
   version writes the watcher, so a fix here helps from the next update on. Guarded by
   `tests/a-restart-is-not-a-bad-version.test.ts`.
