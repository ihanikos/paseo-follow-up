1024. **The worker's code is one byte a character** (`server-bundle-is-latin1`).
   The server bundle Paseo compiles from the packed `index.server.ts` is plain ASCII: no character above U+007F. The
   worker keeps the whole bundle as one V8 string. Node decodes esbuild's UTF-8 output, when it's over ~1 MB, at two
   bytes a character if it holds any character above U+007F, and the string keeps that width all the way to the worker,
   ~5 MB more in each. Escaping it afterwards doesn't shrink it. esbuild already escapes non-ASCII
   in strings and untagged templates, but it keeps many comments as written and copies regex literals and tagged
   templates, and Follow-up can't set Paseo's esbuild options. So the sources the server bundles write comments in
   ASCII (`->`, `...`, `-`) and regex characters as `\u` escapes; UI text in strings stays as written. A runtime
   dependency is imported as the ASCII copy `scripts/vendor-ascii.mjs` builds into `server/vendored/`, never edited by
   hand. 2026-12-17: 2.9.0-beta.9's publish read the worker idle at 235 MB against a 231 MB budget; its heap held the
   bundle as an 8.6 MB two-byte string because of a few hundred characters above U+00FF. 2026-12-22: with those gone the bundle
   was still two bytes a character in the worker, from characters up to U+00FF, nearly all in `opus-decoder`'s WASM.
   Guarded by `tests/server-bundle-latin1.test.ts` (compiles the packed files the way Paseo does, names each file, and
   fails on a planted character) and `tests/vendored-decoder.test.ts` (the copy decodes to the same bytes).
