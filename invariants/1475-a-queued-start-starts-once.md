1475. **A start queued for another host starts there once** (`a-queued-start-starts-once`, `dispatch`'s `handed`,
   `FleetStore.ack`'s `trying`). The app hands the outbox item's id over with it, only to a host whose facts say
   `startsOnce`; that host's Dispatch records the start under it (`handedOver`, shared/errors.ts), and the same id again
   returns the first record before anything can refuse it. The app marks an item `tried` right before each hand-over, and
   hands nothing over when that mark can't be stored. One that was tried and then waited a day ends as "nobody knows",
   never as "never got there", so what it used up stays used. Guarded by `tests/start-elsewhere-once.test.ts`.
