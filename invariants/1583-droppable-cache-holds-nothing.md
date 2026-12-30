1583. **File cache the kernel can drop never holds background work** (`droppable-cache-holds-nothing`). The resource governor
   counts only memory the kernel can't drop: `memory.current` minus `active_file`, `inactive_file` and
   `slab_reclaimable` (`workingSet`, `server/governor.ts`). `shmem` stays in: it can't be dropped, and the kernel lists it
   with anon memory, not under the `*_file` fields. The other side holds just as firmly: anon memory or `shmem` that
   rises reaches constrained at 75 % and critical at 85 % of `memory.high`, before the limit, however much cache is
   beside it (the crash of 2026-11-09 is why the governor exists), and cache that keeps being dropped and read back
   holds work through the memory pressure rule (invariant 2).
   2026-12-29, after builds and tests had filled the cache: 5.4 GB of anon memory beside 16.7 GB of `active_file` under a
   26 GB limit read as 85 %, critical, with memory pressure 0. In half a day background work was held for about a
   third of the time, and more than half of the switches into a hold came from that number alone.
   The harness slot (`memoryBusy`, `scripts/harness.mjs`) waits by the same two rules, the formula and the pressure.
   Guarded by `tests/governor.test.ts` and `tests/harness.test.ts`.
