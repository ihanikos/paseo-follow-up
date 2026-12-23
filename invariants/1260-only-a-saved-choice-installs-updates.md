1260. **Only a saved choice installs updates** (`only-a-saved-choice-installs-updates`). With no saved mode, every
   install is on Tell me: fresh or existing, from npm or from Paseo's plugin list, before setup, after Skip and after
   Close. Only a saved `auto` (setup's Updates row, Settings → General, an agent's request the developer approved, or
   that choice synced from another host) installs a version without a click, and a saved choice is never changed.
   `settingsOf` in `server/updates.ts` holds the one default and takes no other. 2026-12-23, the plugin registry's
   review: a fresh install from Paseo's list could switch to a newer npm version without asking. Root cause: the
   server passed the updater `auto` as a fresh install's default, and invariant 436 only guarded what is saved, not
   what an unsaved default does. Guarded by `tests/updater.test.ts`.
