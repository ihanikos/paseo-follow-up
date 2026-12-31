1568. **Short names stay short in Paseo's compile** (`short-names-stay-short`, `keepShortNames` in `scripts/build-client.mjs`). The
   package ships its client with short names, and Paseo's compile (esbuild, names kept) gives a local another name when
   the same name also stands at the bundle's top level. Two things put one there after our own minify: a `let` in a block
   at a module's top level, which block-scoping lowers to a `var` there, and a function expression's own name
   (`forwardRef(function Text() {})`), which esbuild counts as top-level. So the build renames such a top-level name and
   drops a function expression's name that nothing reads or writes. 2026-12-28: one `e` of each kind turned 19,000 `e` into `e212`,
   6.3 KB of the client's 863 KB gzip in Paseo 0.22.4 and 0.23.0. Guarded by `tests/client-bundle-size.test.ts`: no such
   pair in the shipped entry, and a parameter keeps its name past both.
