1420. **A definition only the worker uses never ships in the client** (`server-only-definitions-never-ship`). The RPC
   contracts and schemas in `shared/` serve both sides, and each is a call at its module's top level
   (`defineRpc`, `lazySchema`). esbuild keeps an unused call, since it could do something, so
   `scripts/build-client.mjs` (`markDefinitionsPure`) marks those two pure as each file loads, and what nothing in the
   client reads is dropped with everything only it read. A new helper that only makes a value at a module's top level
   belongs in that list too. A value only the worker reads that is worked out by other calls (a pattern joined from
   parts, a set) is one call marked `/* @__PURE__ */` where it is written, for the same reason. 2026-12-26: about 100 of them were 12 KB of the client's 819 KB gzip. Guarded by
   `tests/client-bundle-size.test.ts` (no contract or schema in the shipped client that nothing reads, every contract the client calls is in it).
