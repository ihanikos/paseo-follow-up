1328. **A missed open is followed later.** (`a-missed-open-is-followed-later`) A workspace whose agent opens while
   Paseo can't be read is remembered (`server/missed-opens.ts`) and asked about again until Paseo answers, however late
   that is, then followed. Paseo starts its plugins before it answers connections, so this is every start where one
   opens early. The catch-up is one list read for all of them and never waits for the engine's tick, which the governor
   holds on a busy machine, as it is at a start. It follows only what would have been followed at its open and still
   would be: not when following was off then, and not when the workspace was opted out, archived, already followed or
   handed to another agent meanwhile. It loads and messages no agent. One workspace that can't be followed yet
   (Paseo doesn't list it, or its read or write fails) never holds up the others, and is given up on after
   `ANSWERED_TRIES` tries Paseo answered. Before the worker's first connection a quickly refused try costs a short pause that doubles up to the
   gap a lost connection waits (`one-connect-per-probe-while-paseo-is-down`, invariant 2). While such a pause holds
   the connection, the next try for all of them is one, when it ends (`heldFor`), so they are followed within that gap of
   Paseo answering. 2026-12-25: the retry's own back-off could miss the pause's end and wait a whole step more (25 s). 2026-12-24: a start-up
   read's refused connection held every call for 14 s, and the workspaces opened meanwhile were not followed. Guarded
   by `tests/worker-starts-before-paseo.test.ts` and `tests/worker-starts-long-before-paseo.test.ts` (the real worker,
   4 s and 20 s late, with the governor's hold on), `tests/missed-opens.test.ts` and `tests/daemon-connection.test.ts`.
