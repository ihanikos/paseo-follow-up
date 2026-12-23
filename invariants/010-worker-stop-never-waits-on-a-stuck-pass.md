10. **Stopping never waits on stuck work** (`worker-stop-never-waits-on-a-stuck-pass`): stop finishes within one
   deadline, and work that ends inside it is kept. The worker's stop clears its timers, so a wait with no bound on work
   stuck on the daemon, Paseo or a CLI that never answers leaves stop pending for good (a reload waits on the old
   worker). `stopWorker` (`server/teardown.ts`) gives the whole stop one deadline (`STOP_WAIT_MS`, from when stop
   starts) and every wait what is left of it: start-up, hooks, `PrActions.close`, `closeConnections`, `Engine.stop` and
   the store's queue; bounds per wait added up to about 45 s. `Store.close` refuses new mutations at once, commits one
   already accepted if it finishes inside the deadline, and drops (with the "stopping" error, writing nothing) one that
   finishes after it. `STOP_WAIT_MS` (1.5 s) fits inside Paseo's own stop window: a plugin still running 2 s after
   `shutdown` gets SIGTERM. The deadline covers the worker's whole `stop()` (`index.server.ts`): `stopWorker` is the only
   thing it awaits, and a part that isn't a step of its own (the secrets guard, whose stop waits for its start) runs
   beside the steps, so being stuck costs them nothing. 2026-12-22: the guard had its own 1.5 s before `stopWorker`'s
   (since 2.9.0), so a stop during a stuck start-up took 2.7 s; SIGTERM came first, a change start-up's batch still held
   was lost and `worker.lock` stayed behind. A guard lease left by a killed worker is taken back at once by the next one.
   Guarded by `tests/worker-stop.test.ts` and, over the whole `stop()`, `tests/worker-stop-whole.test.ts`.
