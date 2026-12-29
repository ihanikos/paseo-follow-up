1540. **Paseo's records come from Paseo** (`paseo-s-records-come-from-paseo`). Where an agent's chat is (its provider,
   folder and session id) is asked of the daemon (`server/agent-records.ts`), never read from Paseo's own files or
   database: 0.23 moved them, and may again. Every ask is metadata only, so it wakes no agent, and a pass over many agents
   (link titles, the archive review, the agents pill) shares one list a minute, never one request each. "Couldn't read" and
   "there is none" stay apart: a failed read throws, null means Paseo has no such agent, and the archive review never
   offers a workspace as finished off a read that failed or a chat it didn't find. Nothing of an agent's launch settings is
   kept. The one exception is recovery on a Paseo before 0.23 (`recovery-says-what-it-left-out`).
   2026-12-28, Paseo 0.23.0: agents and workspaces moved into a database, and the readers of the old files would have found
   nothing without a word.
   Asking whether an agent has any history is never done with a chat read: Paseo answers one for an agent that isn't
   loaded and never had a turn by starting its provider. Such an agent's chat is "unread". A main agent missing from
   Paseo's list is asked about by its id: an archived one is at rest, and any other answer, or none, is "unknown", so the
   archive review neither judges nor archives its workspace.
   Guarded by `tests/paseo-records.test.ts`, `tests/never-wake.test.ts` (a sweep over agents without history) and
   `tests/archive-review.test.ts`.
