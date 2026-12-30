1420. **A definition only the worker uses never ships in the client** (`server-only-definitions-never-ship`). The RPC
   contracts and schemas in `shared/` serve both sides, and each is a call at its module's top level
   (`defineRpc`, `lazySchema`). esbuild keeps an unused call, since it could do something, so
   `scripts/build-client.mjs` (`markDefinitionsPure`) marks those two pure as each file loads, and what nothing in the
   client reads is dropped with everything only it read. A new helper that only makes a value at a module's top level
   belongs in that list too. 2026-12-26: about 100 of them were 12 KB of the client's 819 KB gzip.
   Constants made by a call of a built-in (a list of words, a pattern, a table made from another one) stay the
   same way, so `dropUnread` takes out of the finished bundle what nothing in it reads, where making it provably does nothing else
   (`onlyMakes`), and with it what only that read (2026-12-28: 3.4 KB gzip). A call of a function of ours is kept, so a value only
   the worker reads that is worked out by one is a call marked `/* @__PURE__ */` where it is written. Guarded by
   `tests/client-bundle-size.test.ts` (no contract or schema in the shipped client that nothing reads, every contract the client calls is in it).
