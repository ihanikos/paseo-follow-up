936. **A restart with two hosts draws every host** (`a-restart-with-two-hosts-draws-every-host`). With Follow-up on
   two hosts the page runs two copies, each its own module, and a copy isn't told its host when it starts. Each copy
   keeps its last-known records under its own host's keys (`hostedKey`, `shared/last-known.ts`) within its share of the
   total (`hostShare`), and the fleet marks (`fleetMarkKey`, one entry per host, invariant 314) say the page had several hosts. After a reload a copy
   waits for its host before it draws: a mounted surface's `host.id`, its place in the merged list (`noteHost`,
   `client/fleet-view.tsx`) or one of its own workspaces in the app's list
   (`a-copy-adopts-only-its-own-host`, invariant 881); then its stores draw that host's records, unless the feed answered first. The route's host is never
   taken as a copy's own there; a copy that never learns its host keeps nothing and leaves the others' records alone; a
   host's mark ages out with `LAST_KNOWN_MAX_AGE_MS`, and with one host marked the page is one host's again. One host is
   unchanged: drawn on the first frame, the same keys. Amends invariant 213, which dropped every record
   once a second copy was alive, so each reload with two hosts started Home and the sidebar empty until both workers
   answered. The first page after a second host was added has no mark yet, so its first copy draws the one-host record at
   once, and may be the new host's. That record is taken back (`back` in `recallLastKnown`) when a second copy starts or
   the copy proves to be another host's, is drawn again only on the host it was kept for, and is never kept as another's
   (`a-second-host-draws-only-its-own-rows`, 2026-12-31).
   2026-12-16 (fleet stage 2, fleet-design.md: "last-known keyed by host so a client restart with two hosts no
   longer blanks"). Guarded by `tests/a-restart-with-two-hosts-draws-every-host.test.ts` and
   `scripts/check-multi-host.mjs --last-known`.
