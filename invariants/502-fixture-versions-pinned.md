502. **A harness check never takes its fixture version from a moving npm dist-tag** (`fixture-versions-pinned`). A
   version a check installs, packs or compares against is a named constant (`LAST_1X` in `scripts/check-move.mjs`),
   never what `npm view <pkg>@beta|@latest|@next` (or a bare `npm view <pkg> version`, or a packument's `dist-tags`)
   says today: a tag moves on and the check then tests something else. 2026-12-15: `test:move` read its 1.x base from
   `@beta`; once that was 2.9.0-beta.2, already under the new id, the check failed on main before reaching the move.
   The same day `test:move:registry` failed because it read only the tools an agent lists, while since invariant 139
   `retry_move` is reached through `find_action`/`run_action`; a check counts what an agent can use, listed or not.
   One exception, named in the test: `check-job-tools.mjs --newest`, run by hand before a release, tests the newest
   CLIs on purpose; CI runs it pinned.
   Guarded by `tests/fixture-versions-pinned.test.ts` (a scan of `scripts/`). Once pinned, the check found a product
   bug: the move's rollback read its enable's reply, so an old id running again after a dropped connection logged
   `move-rollback-failed`; it is now judged by the plugin list (`a-rollback-is-judged-by-the-plugin-list`, `runMove`
   in `server/update-watchdog.mjs`, `tests/legacy.test.ts`).
