468. **A registry install updates from npm** (`registry-installs-update-from-npm`). An install from Paseo's plugin list
   gets what an npm install gets: checks, Install automatically, Tell me, the Beta channel and rollback, from npm
   (`selfUpdates`, `shared/updates.ts`; `updatable`, `server/updater.ts`). Paseo moves a registry install only to the
   list's reviewed pin and refuses any other target, so the installer switches it to npm under the same id
   (`run` with `job.registry`, `server/update-watchdog.mjs`): plugin settings saved and put back around Paseo's remove,
   `plugin-data` untouched, the checked integrity confirmed, then probation; any failure puts the registry install back
   (else the old version from npm). Every place the developer installs an update or turns automatic on
   says what the switch means (`switchLine`, `sourceLine`). 2026-12-14, the
   developer: a user who installed from Paseo's plugin list had no Beta channel and read "managed by your checkout";
   "I want them to be able to have all the features we have." Guarded by `tests/registry-updates.test.ts` and
   `npm run test:registry-updates` (an isolated daemon: registry install, a beta that fails and goes back to the
   registry, a stable and a beta that stick, data and settings intact).
