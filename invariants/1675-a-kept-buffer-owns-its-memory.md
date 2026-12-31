1675. **A kept buffer owns its memory.** (`a-kept-buffer-owns-its-memory`) Node cuts small buffers (`Buffer.from`, a small
   `Buffer.concat`) out of a shared 64 KB block, and one that is kept keeps its whole block. Bytes that outlive the call
   that made them are made with `ownBytes` or `ownCopy` (`server/own-bytes.ts`): an inbox entry's saved bytes, with its
   key in front, so no list of keys outlives the agents (`server/inbox.ts`), a pull request statistics record's
   (`server/pr-stats-store.ts`), and what is left of a run file (`server/outside-runs/progress.ts`). Bytes used once stay
   with `Buffer.from`. 2026-12-31: the inbox kept a 40-byte key per agent, and 400 of them held 25 MB. Guarded by
   `tests/a-kept-buffer-owns-its-memory.test.ts`, which measures the bytes held.
