1612. **A wait follows nothing.** (`a-wait-follows-nothing`) An agent can be told about a PR no workspace follows, and about a branch that
   has no PR yet (`tell_me_when`). Those are read for the wait alone, at most every 2 minutes, through the same budget, probes and
   reserve as every PR, and forgotten when it ends (`server/tell-outside.ts`): nothing is registered, no workspace, task or list
   changes, and no agent but the one that asked hears of it. An older PR of the branch, and a stranger's fork with the same branch
   name, are never taken for the one it waits for. 2026-12-28, on what `tell_me_when` should cover: "Everything here is not only for the
   assistant, but for any workspace". Guarded by `tests/tell-me-live.test.ts`.
