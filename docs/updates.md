# Updates (self-update)

Follow-up checks npm for a newer version of itself, and can install it, watch it, and roll it back. The UI is the
Updates part of Settings → General (`UpdatesSections` in `client/updates.tsx`), Home's one-line notice
(`UpdateNotice`: a rollback, or in Tell me every newer stable release, per `announcesUpdate` in `shared/changelog.ts`), and setup's Updates step (`UpdatesStep`). Settings → General also holds **Show What's new after updates** (`enable_whats_new`, [settings.md](settings.md#release-notes-whats-new-and-updates)). Users read about it in [guide.md](guide.md#updates-and-whats-new).

## Files

| File | What it does |
| --- | --- |
| `server/updater.ts` | `Updater`: the schedule, checks, the quiet window, Install now, the provenance and notes cache, and the view (phase, notice, history). It reads `updates.jsonl` back to tell what the installer did. |
| `server/update-registry.ts` | `RegistryChecker`: one abbreviated-metadata request with an ETag. Six hours between scheduled checks, a minute when Settings opens, 5 s for Check now (a double press). |
| `server/update-provenance.ts` | `checkProvenance` reads a version's SLSA statement: its subject sha512 must equal `dist.integrity`, and the workflow repository must be this repo. `tarballChangelog` reads `package/CHANGELOG.md` from the tarball, checked against that integrity. Neither verifies Sigstore signatures, and the README says so. |
| `server/update-watchdog.mjs` | The detached installer. It previews and applies the update through Paseo's plugin-update calls, pinned to the checked integrity, then watches the plugin list and `heartbeat.json`, and rolls back the same way. `server/update-watchdog-source.ts` is generated from it by `scripts/build.mjs`; `server/update-watchdog.d.mts` holds its types. |
| `server/updates.ts` | `UpdatesStore` (`updates.json`) and `settingsOf` (the defaults). |
| `shared/updates.ts` | The view schema, modes, every state's copy (`statusCopy`), the channel hint and General's phone line (`generalSummary`). |
| `shared/update-policy.ts` | The quiet window (`quietWindow`), busy text and the probation length. `probation` itself lives in the watchdog. |
| `client/updates.tsx` | `UpdatesSections`, `StatusCard`, `UpdateNotice`, `UpdatesStep`, `useUpdates`. |

## RPCs and agent tools

- `follow.updates` returns the view. `{ check: "settings" }` asks npm unless the mode is Off or a check ran in the
  last minute; `{ check: "manual" }` always asks.
  - Tools: `updates_status` (read) and `check_updates` (write, no plan).
- `follow.set-updates` sets `{ mode, channel, enable_whats_new }`. Tool: `set_updates` (planned).
- `follow.install-update` takes `{ version, anyway? }`. Tool: `install_update` (planned).
  - It refuses a version whose provenance failed, even with `anyway`.
  - Without `anyway` it installs at once if nothing is busy, otherwise it waits.
- `follow.dismiss-update-notice` is exempt from parity: it hides Home's line for the person looking at it.

## Defaults and modes

- With no saved mode every install is on Tell me: fresh or existing, from npm or from Paseo's plugin list. Only a saved
  `auto` ever installs on its own (invariant 1260, `only-a-saved-choice-installs-updates`; `settingsOf` in
  `server/updates.ts` holds the one default), and a saved choice is never changed.
- Setup's Choose page shows the mode in effect, so it starts on Tell me first; one click turns Install automatically on.
  Finish saves what it shows through `follow.set-updates` only when no mode is saved yet (`finishSavesUpdates`; the
  updates view's `modeChosen`). Skip and Close save nothing, so Tell me keeps applying.
- Off means no scheduled checks and no check when Settings opens. Check now still works.
- Home's available-update line follows `update-notice-every-stable`: major, minor and patch releases count;
  prereleases, first installs, downgrades, Install automatically and Off stay quiet. Dismissal is per version.
- Channel: Stable (`latest`) or Beta (the newer of `beta` and `latest`). It starts from the installed version, and
  Stable never offers an older stable than what runs (`offerFor` in `shared/version.ts`).
- npm and Paseo-registry installs update themselves (`selfUpdates` in `shared/updates.ts`). A Git checkout, a local
  folder or an unknown source never checks or installs; Settings → General and setup still show the mode and channel,
  disabled, with the reason and `REINSTALL_COMMAND` (Copy command), never hidden (invariant 469).
- Only an install from npm is ever replaced (invariant 953, `updates-replace-only-npm-installs`): a plain npm install, or a registry's
  npm pin. A registry entry backed by Git counts as Git. The Updater looks at Paseo's list again right before it
  starts the installer, and the installer (`fromNpm` in `server/update-watchdog.mjs`) reads the row again before
  every step that changes the install: before applying or switching, on every probation look, and before a rollback
  or a switch back. Finding a local folder, a linked checkout, a dev build or a Git checkout there (the developer can
  swap it in at any time, even mid-probation), it ends with `failed` ("… so the installer left it alone") and
  touches nothing. The 2.0 move does the same for the old id before disabling it and for the new id before its
  rollback removes it (`move-failed`), and never enables the old id next to the developer's install.

## Registry installs (Paseo's plugin list)

A registry install is an npm install Paseo records with its registry (`plugins/sources.json`: `{ kind: "npm",
registry: { url, id } }`; the plugin list shows `installation.identity.registry`). `paseo plugin install
tomgrin10/follow-up` installs the registry's reviewed pin (`npm:paseo-follow-up@<pin>`) under the manifest's id, and
Paseo's own update only ever moves it to the next pin: it refuses an update target for it ("Registry updates use only
the reviewed registry pin"), and `paseo plugin install` refuses an id that is already configured. So (invariant 468):

- Checks, channels, the quiet window and provenance are npm's, exactly as for an npm install (npm is the source of
  truth; the pin lags behind its review). A registry install still under 1.x's id waits for the move below first.
- The installer switches it to npm (`run` with `job.registry` in `server/update-watchdog.mjs`): it copies
  `plugin-settings/follow-up/` to `plugin-data/follow-up/plugin-settings.before-switch`, removes the plugin (Paseo
  deletes its settings, never `plugin-data`), copies the settings back, installs `npm:paseo-follow-up@<version>` (same
  id, from the manifest), checks the installed integrity in Paseo's `package-lock.json` against the checked one, then
  runs the same probation. The `installing` event carries `switch: "registry-to-npm"`, and `updated` says it's now
  from npm (Update history shows it).
- Going back (probation failed, a different artifact, npm failing after the remove) removes what's there, restores
  the settings and reinstalls from the same registry (`registrySources`), else `npm:paseo-follow-up@<from>`.
- Every place the developer installs an update or turns automatic on says what the first update changes (`switchLine`):
  Settings → General under the status card (`sourceLine`), setup's Updates row, Home's notice and the Hosts card's row.
  After the switch the install is npm and the line is gone. `copyCommand` for a registry install reinstalls from npm, since `--version` is
  refused. `npm run test:registry-updates` proves it end to end in an isolated daemon.

## Installing

1. The version must be newer, listed on npm, and trusted. Provenance is checked once per version and cached in
   `updates.json`.
2. Automatic installs wait for a quiet moment: no agent running, and no ranker, Summary job, PR action or repair
   being sent, for 5 minutes in a row. After 24 hours of waiting, any idle moment will do. This is event-driven:
   turn starts and ends call `Updater.activity()`, one timer covers the rest, and timers exist only while an update
   waits. Agent status comes from the directory's agent list (one fresh agent list right before installing),
   never from timelines.
3. `spawn` writes `update-watchdog.mjs` to plugin-data and starts it with `detached: true`. The job goes in
   `FOLLOW_UP_UPDATE_JOB` in its environment, never on the command line. It carries the Paseo home, not a password field
   (a `PASEO_DAEMON_URL` travels as set, so any userinfo in it goes too):
   the installer reads `PASEO_PASSWORD`, `PASEO_PASSWORD_FILE` and the legacy file from the environment it inherits.
   `update-watchdog.lock` holds its pid.
4. The watchdog applies the update. The new worker writes `heartbeat.json` once it is ready. For 10 minutes, every
   15 s, the watchdog reads the plugin list and the heartbeat, and rolls back when:
   - Paseo reports the plugin failed or missing;
   - the heartbeat carries an error;
   - nothing reports in within 2 minutes.
5. A rolled-back version is never retried automatically. A failed install is retried after the next successful
   check. Paseo itself refuses a build that can't load while applying it, which shows as "Couldn't install".
6. `VersionsStore.started` treats a downgrade as no update, so a rollback never shows "Updated to" or What's new.
7. The phase is read back from `updates.jsonl` on every view, from the installer's steps only (the move's steps share
   the file) and settled against the running version: a phase tied to a version at or below the one running (an
   installer that died before a newer version went in through `paseo plugin`, a failure or rollback since superseded)
   reads as current, or updated (`staleUpdatePhase` in `shared/updates.ts`). A live installer's own installing and
   settling are the exception. The invariant is `update-phase-never-outlives-its-version` (`updatePhaseViolations` in
   `shared/status-invariants.ts`, grid in `tests/updater.test.ts`).

## Moving from 1.x

Paseo never changes an installed plugin's id: an update or the 1.x auto-updater keeps the id the plugin was installed
under (checked on Paseo 0.15.4 and 0.16 in an isolated harness), and a plain install of the new id sits next to the
old one. 1.x ran under an older id and data directory (`shared/legacy.ts` names both), so 2.0 moves itself once.

- **Data** (`server/data-move.ts`): the first 2.0 start that finds `plugin-data/follow-up` missing copies 1.x's
  directory to a temporary sibling and renames it into place. It runs synchronously at the top of `contribute()`,
  skips files that belong to a live process (`worker.lock`, `heartbeat.json`, `update-watchdog.lock`,
  `hooks-enabled.json`), waits up to 10 s for a 1.x worker that still holds the old lock, and writes
  `migrated-from.json` (with the old `state.json`'s time). A second start finds the directory and does nothing, unless
  1.x wrote its `state.json` after the copy (a failed 2.0 start was rolled back to 1.x): then the stale copy is kept
  as `.follow-up.before-<time>` and the data is copied again. The old directory is never deleted.
  Two compatibility files are written there: `mcp.mjs` becomes a shim that runs the current bridge (1.x recovery
  agents run that path), and `heartbeat.json` is written next to the new one while the old directory exists, because
  a 1.x installer on probation reads it (drop that in the release after 2.0.0). Wait jobs prepared before the move
  keep their receipts in the old `wait/jobs`; `server/wait-jobs.ts` looks there for a job it can't find.
  The 1.x installer that installed 2.0 logs the end of its probation (`applied`, `updated`) in the old `updates.jsonl`,
  after 2.0's first start made the copy; `readEvents` (`server/updater.ts`) adds the old file's events newer than
  `migrated-from.json`, so the update history ends with that update (drop that with the heartbeat).
- **Plugin id** (`server/plugin-move.ts`, run by `runMove` in `server/update-watchdog.mjs`): an npm install still
  under the old id waits for the same quiet rule as an update (no agent mid-turn, nothing busy, a quiet stretch) and
  for no installer to be alive, Follow-up's or a 1.x one still on probation (its lock is in the old directory). Then
  the watchdog copies `plugin-settings/<old>/` to `plugin-settings/follow-up/` (Paseo deletes a plugin's settings
  when it's removed), disables the old id (never two workers), installs the same version from npm (which takes the
  manifest's id), runs probation, and removes the old id only after it passed. Any failure removes the new id and
  enables the old one again, which is still on disk; the rollback counts as done when Paseo lists the old id running,
  whatever the enable answered (a dropped connection retries an enable that landed, which then says "already running";
  `move-rollback-failed` only when the old id stays down). Each step goes to `updates.jsonl` (`moving`, `move-installed`,
  `moved`, `move-rolling-back`, `move-rolled-back`, `move-failed`). A move that failed isn't retried by itself.
- **What you see**: one quiet line in Settings → General ("Moved to Follow-up's new plugin id", or why it went back,
  with Try again). `updates_status` reports the same as `move`, and `retry_move` (planned) is Try again. Git and
  local installs can't reinstall themselves; the line says how to move by hand.
- **Installs from Paseo's plugin list** (the registry, `tomgrin10/follow-up`; 0.3.1 and 1.0.1 were pinned there): they
  run under the old id too, and Paseo updates them only to the registry's reviewed pin (`--version` is refused), so
  1.x's updater never touches them. Once the pin is 2.0 and the developer updates, the move above runs the same way,
  except the install step reinstalls from the same registry (`owner/slug`, then `host/owner/slug` for an HTTPS
  registry), checks that the new id came from that registry, and runs probation against the version the pin installed.
  `npm run test:move:registry` covers it.
- **Labels, prefixes, env, registrations**: recovery agents 1.x started keep their labels and `isRecovery` accepts
  both; old batch and recovery prefixes in transcripts are recognised (`splitBatchText`, `isPluginPrompt`); sessions
  opened before the upgrade keep 1.x's env names, which the hook and bridge still read (the worker writes them with a
  prelude from `withRuntimePrelude`); the hook reconcile drops both markers; the bridge and the worker call the
  plugin under either id (`invokeSelf`).

## Several hosts

With Follow-up on two hosts or more (invariant 493, `client/hosts-card.tsx`), Settings → General starts with the
Hosts card in place of the top line (other categories keep it): one row per host Paseo knows, in Paseo's order, tagged
You're here (the route's host), The Assistant runs here (invariant 478) and Offline. Each row reads that host's own
copy's `follow.updates` (no npm request) and says its version in its own updater's words (`hostRow`,
`shared/hosts-card.ts`): up to date, ready, waiting for its agents (with Update now), installing, just updated,
rolled back or failed (Try again, never retried on its own), not verified, updates by hand (a Git checkout or local
folder: no button, Update all skips it), No Follow-up here (add it from Paseo's Settings → host → Plugins), or an
offline host's version when last seen.

Every host updates to one version (`targetVersion`): the newest any host runs or has been offered, never a downgrade.
Update sends it to that host's own copy (`follow.install-update`, which still waits for that host's quiet moment and
keeps its watchdog and rollback); Update all, shown when two hosts or more are behind, does the same for each. Nothing
is queued for an offline host: with Install automatically it catches up on its own timer. The mode and channel are
the same on every host (invariant 481), so the section below the card reads "How every host updates".

The card hands every copy what it saw (`follow.hosts-seen`, kept in `hosts-seen.json`, `server/hosts-seen.ts`),
when it changed. `updates_status` carries it as `hosts` (with `asOf` and `stale` after a day); `install_update { host }`
installs only on this host, and another host's name is refused with how that host gets the update (U8).

## Data files (plugin-data/follow-up)

`updates.json` (mode, channel, dismissed notices, the waiting update, provenance and notes caches),
`registry.json` (the last npm answer), `updates.jsonl` (every install step), `heartbeat.json`,
`update-watchdog.mjs` and `update-watchdog.lock`.

## Testing

- Unit tests: `tests/updater.test.ts`, `tests/update-registry.test.ts` and `tests/update-policy.test.ts`.
- Registry installs end to end: `npm run test:registry-updates` (`scripts/check-registry-updates.mjs`, needs
  `PLAYWRIGHT_CORE` and `CHROMIUM` for its renders; run it through harness-slot).
- End to end: an isolated daemon installs from a fake npm registry (`npm_config_registry`). It runs good, untrusted
  and failing versions, with `FOLLOW_UP_UPDATES_FAST=1` for short timings (quiet 90 s, probation 60 s). Never point
  it at the live daemon.
