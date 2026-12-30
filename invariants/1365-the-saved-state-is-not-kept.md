1365. **The store keeps one state, not two.** (`the-saved-state-is-not-kept`) `Store.saved` says which state `state.json`
   holds, by identity, so an unchanged one is neither validated nor written again. It is a weak reference: a tick that
   only refreshed read times is written up to `VOLATILE_WRITE_MS` later, and a strong one kept the whole state before it
   alive until then (2026-12-24, a heap snapshot at 140 workspaces: 2.8 MB held by that field alone). What is written and
   when doesn't depend on it. Guarded by `tests/store-keeps-one-state.test.ts`: the old state is collected while the
   write still waits, an unchanged state writes nothing, a failed write is tried again, and only a changed workspace is
   validated again. Whoever else knows the state by identity holds it weakly too: the engine's last discovery and
   `ListCache` (its state and workspaces). A full pass moves every workspace's read times after discovery ran, so each kept
   the state before it until its own next turn (2026-12-30: up to three states at rest). One that is gone counts as changed.
