1254. **A job runner always ends** (`a-job-runner-always-ends`). The Wait runner (`server/wait-runner.sh`) waits again only
   after a stop, and then only when a signal interrupted the wait it just made (`job_trapped`) or once more, so every
   pass of its loop is paid for by a signal and none by the state of a pid. A pid the shell refuses to wait for (127,
   not a child) ends the wait, with the status it already has if there is one. 2026-12-23, a user reported it on 2.8.1: that runner waited again for as long as
   `kill -0` found the pid, so a live pid that wasn't its child looped flat out and "not a child of this shell" grew
   the job's log to 69 GB. Fixed since 2.9.0 with invariant 506. Guarded by `tests/wait-runner-ends.test.ts`, which runs the
   shipped runner under `sh` and `bash` with a foreign live pid and with signals landing all through the wait.
