1627. **Every file waits for the lock** (`every-file-waits-for-the-lock`). Invariant 1358 holds for every file beside
   `state.json` too. Until the worker holds the lock, a store that keeps what it read takes no change (the same answer as
   `Store`'s), and once the lock is held it drops what it kept, a read that began before the lock included, and reads the file
   anew. What it reads at once is there before the worker's start goes on. Settings sync starts no round before the lock. The rule is in `server/write-behind.ts`: a `WriteBehind` joins by itself and must say what to drop (`forget`), any other
   store joins with `untilLock`. What only a session says once is not refused but added to the previous worker's last save:
   of two times for the same thing the later one stays, also when what was heard was no news then. A worker that stops before
   everything is read anew never says the lock is held.
   A save cut off by a kill or a full disk leaves the file as it was, whole; only the change that hadn't landed is lost.
   2026-12-24: agent settings, setup's progress, questions, update choices, which PRs were seen and what was known of merge
   labels lost the previous worker's last save this way. Guarded by `tests/files-before-the-lock.test.ts`, `tests/files-before-the-lock-worker.test.ts` and
   `tests/reads-before-the-lock.test.ts`, which calls every RPC during the wait.
