1474. **A start on another host is on its way until that host answers** (`a-start-elsewhere-is-on-its-way`, `HeldPlans.landed`,
   `FleetStore.onEnd`). What it used up (a press, a card's plan) comes back only when nothing started for certain: that
   host's Dispatch refused what it was given, or a day passed before the app tried to hand it over. A device says that it
   does before it does, and is refused once the item left the queue. Every hand-over of one item gets the answer of the
   first. Only such a refusal (`Refused`, before anything is
   recorded) goes out as "Nothing started" (`notStarted`, shared/errors.ts); "is starting already" can be this very start
   handed over twice and never does. Nothing after the record may throw. Any other error, a timeout, no answer or an older
   host says nothing: what it used up stays used, and the Assistant hears that nobody knows. While it waits, also after a
   restart, the same work can't start here. The item leaves the outbox, on disk too, before anything comes back; when that
   can't be saved, the end waits until it is (`owed`). A press
   that came to nothing also corrects the other cards it closed (`unclaimIn`). Guarded by `tests/one-press-other-host.test.ts`,
   `tests/start-elsewhere-once.test.ts` and `tests/one-press-one-start.test.ts`.
