1286. **Closed notes stay closed** (`closed-notes-stay-closed`). A person who closed What's new never sees those notes
   again on that device, whichever host shows next. The device's mark (`NOTES_SEEN_KEY`, `client/notes-seen.ts`) is one
   for every host the app shows, so it only goes up, and only to a stable or an rc: a host on an older version, a
   downgrade and a beta leave it alone. Its key is one that versions up to 2.10.1 don't write, since those set
   `LAST_SEEN_KEY` to whatever their host runs. The mark and the open window are the page's, as each host's copy is its
   own module. The class: a per-device mark that says something about one host. Such a mark either names the host or
   the thing it is about, or can only move one way. 2026-12-23: a person with Follow-up on a laptop and a VM got the
   same notes on every workspace they opened. Guarded by `tests/closed-notes-stay-closed.test.ts` (two copies over one
   storage) and the grid in `tests/update-announcements.test.ts`.
