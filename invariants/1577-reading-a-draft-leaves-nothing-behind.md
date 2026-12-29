1577. **Reading a draft leaves nothing behind** (`reading-a-draft-leaves-nothing-behind`). A view of a saved part
   (`server/cow.ts`) says itself what it stands for, through a private symbol; no worker-wide table lists the views,
   and an object that only inherits from a view is its own value. V8 drops a WeakMap's dead entries but keeps its table
   at the largest size it ever had, through full collections too: until 2026-12-29 one table over every view held 16 or
   32 MB on a large install for a few thousand live entries, and which of the two was decided by how many parts were
   read between two collections, so two starts of one version differed by 16 MB. A worker-wide WeakMap or WeakSet keyed
   by objects made per read is the same mistake. Guarded by `tests/drafts-leave-no-table.test.ts`.
