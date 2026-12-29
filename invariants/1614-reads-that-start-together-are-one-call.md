1614. **Reads that start together are one call** (`reads-that-start-together-are-one-call`, `joinedRead` and `useJoinedRpc` in
   `client/joined-reads.ts`, `follow.reads`). Paseo opens a connection for every plugin call, so the plain reads the app
   sends in the same moment (`JOINED_READS`) go as one: agent titles and usage at the start; setup, the release notes and
   the Pull requests badge together once the first screen is drawn; a workspace's own read, its cards and the reviewer
   settings when it opens. Each still runs its own handler and is named by itself when it is slow. An answer that is
   missing (an older host, one read that failed) is asked for by itself, so no read depends on the others. A read that
   can take seconds (a brief) is never joined: it would hold the rest. Guarded by
   `tests/reads-that-start-together.test.ts`.
