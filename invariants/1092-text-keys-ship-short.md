1092. **Text keys ship short** (`text-keys-ship-short`). A text key like `home.cardViewBody.moreContext` named one
   string twice in the packed client: as the literal at each call site and as the table's nesting. On the PR that moved
   Home's text into keys, the key names were most of its +25 KB raw growth. So the client build, and only it, gives
   every leaf key a short id (`textKeyIds` in `scripts/build-client.mjs`: `a`, `b`, ... `aB`; a plural form is its
   base's id plus `_one` / `_other`, so the lookup, which appends the suffix, resolves from the base key), loads each
   area's table flattened to `{ <id>: English }` (with invariant 1027's note strip) and rewrites every string literal
   that is a full key, wherever it sits, to its id (`shortenTextKeys`). A template that spells a key
   (`issues.decision.${d}`) becomes a lookup over the keys it can spell, reading no key for any other value. A key
   the rewrite can't see fails the build, so the build knows every key the client can ask for and leaves the other
   texts (the worker's own, and those of components nothing in the bundle draws) out of its tables: a literal that is the start of keys (`"issues.decision." + d`) or a template
   that starts with an area's name and spells no key. Client code reads text by key through `t()`, never through
   `englishText()`'s nesting. Source, the worker (Paseo compiles `index.server.ts` from source) and
   `npm run i18n:export` keep full keys. Guarded by `tests/client-bundle-size.test.ts`: no full key in the compiled
   client, every key and plural form reads the same English through the shortened build, templates resolve and
   unseen keys fail, and no client file reads `englishText()` by nesting.
