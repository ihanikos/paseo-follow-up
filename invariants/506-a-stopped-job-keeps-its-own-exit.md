506. **A stopped job keeps its own exit** (`a-stopped-job-keeps-its-own-exit`). A Wait job stopped by TERM, INT or
   HUP writes the exit its command returned, never the runner's interrupted `wait`. Under a time limit the runner waits
   on timeout(1) in the background and a small shell around the command writes the command's exit to the job's `exit`
   file; after a stop that file is the receipt, not `wait`: a signal landing as the job ends makes bash answer
   with the signal, or with -1 and the exit lost for good. Every stop is forwarded, and the runner waits until that file is there or two
   waits in a row end with no signal during them. It never ignores a signal to get there: bash told to ignore INT was
   seen looping for good at full CPU on a single stop. A SIGINT every millisecond can still crash or hang bash itself,
   whatever the runner does. No `exit` file: 143, or 137 after the KILL. Whether a job finished is
   never read from `kill -0`: dash reaps a finished child by itself at the next command boundary, so a job that exits
   right after the interruption is already gone while `wait` still returns the status dash kept. 2026-12-15 (CI, a
   docs-only PR): SIGINT to the launcher, receipt 130 instead of 143 after 102 ms, about 1 run in 150 under load.
   Guarded by `tests/wait-jobs.test.ts` (a preload holds the runner's forwarding `kill()` until the job has exited, so
   it is always reaped first). 2026-12-25 (CI, bash): SIGINT's exit in the receipt of a job that exited 3; one signal as the job ended
   was enough about 1 time in 60. Guarded by `tests/wait-runner-ends.test.ts` too, which also covers a command that
   timeout(1) left behind when it was stopped right after its fork.
