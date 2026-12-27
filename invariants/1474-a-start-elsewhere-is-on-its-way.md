1474. **A start on another host is on its way until that host answers** (`a-start-elsewhere-is-on-its-way`, `HeldPlans.landed`,
   `FleetStore.onEnd`). What it used up (a press, a card's plan) comes back only when nothing started for certain: that
   host's Dispatch refused it, or it waited a day. `follow.dispatch` refuses only before it records anything and says so
   (`notStarted`, shared/errors.ts), and nothing after the record may throw. A timeout, no answer or an older host's error
   says nothing: what it used up stays used, and the Assistant hears that nobody knows. While it waits, also after a
   restart, the same work can't start here. The item leaves the outbox, on disk too, before anything comes back. A press
   that came to nothing also corrects the other cards it closed (`unclaimIn`). Guarded by `tests/one-press-other-host.test.ts`
   and `tests/one-press-one-start.test.ts`.
