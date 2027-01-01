1707. **Tests write only in their own home** (`tests-write-only-in-their-own-home`). A file under `tests/` never
   writes, creates, moves or removes anything at a path from `homedir()`, `userInfo().homedir`, `HOME`, `USERPROFILE`,
   `PASEO_HOME`, `CLAUDE_CONFIG_DIR`, `CLAUDE_SECURESTORAGE_CONFIG_DIR`, `CODEX_HOME`, `GH_CONFIG_DIR` or
   `XDG_{CONFIG,DATA,STATE,CACHE}_HOME` unless it pointed that variable at a temp dir first: it may run directly,
   without the suite's preload. Only `fileTempDir(prefix, homedir())` may make a directory there (a short unix-socket
   path): a new one of its own, removed after. With the preload (`tests/hermetic-env.mjs`) the file and the processes
   it starts also get a home of their own and none of the inherited config dirs. `homedir()` is never mocked.
   2026-12-31: `tests/background-ai-with-room.test.ts`, run directly, replaced the developer's
   `~/.claude/settings.json` and `~/.codex/config.toml` with its samples. Guarded by
   `tests/tests-write-only-in-their-own-home.test.ts` (a syntax-tree scan of every file under `tests/`, with sources
   it must find and must allow) and `tests/tests-have-their-own-home.test.ts` (the preload, and that file run directly
   on a stand-in home). What the scan can't see is listed in `tests/support/home-write-guard.ts` and docs/testing.md.
