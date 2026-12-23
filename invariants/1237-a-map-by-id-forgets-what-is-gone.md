1237. **A map by id forgets what is gone** (`a-map-by-id-forgets-what-is-gone`). The worker runs for days, so a Map or
   Set it keeps by agent, workspace or PR id says what removes its entries once that agent, workspace or PR is gone, and
   an entry's age limit is applied by something that runs anyway, not only when the same id is read again. The full list
   that says who is gone can be old, so an entry it lacks goes only once it has been unused as long as the list can be
   old, and never while work on it is running. An id still listed keeps its entry: forgetting never costs it a read.
   2026-12-22, heap snapshots of 2.10.0-beta.9 and 2.9.2: `TurnTimeline` kept every agent's last turn until the worker
   stopped (21 MB for a thousand finished agents with 20 KB turns). Now discovery drops them
   (`TurnTimeline.forget`, beside the history cache), and the engine's regular pass drops the Forgejo status of PRs no
   longer tracked (`Forgejo.keep`). Guarded by `tests/turn-timeline-forgets.test.ts`, `tests/forgejo.test.ts` and
   `tests/maps-forget.test.ts`, which lists every long-lived map that only adds entries with what bounds it, or as a gap
   still open: a new one fails until it removes entries or is listed.
