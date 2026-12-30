1700. **The package ships a built server** (`the-package-ships-a-built-server`). Paseo compiles a plugin at every start, before its
   worker exists and before it lets anybody connect, and has esbuild resolve every import of every file on its own. From source
   (~600 files, ~3,300 imports) that took 25 to 40 s of a busy computer, and minutes where a test Paseo got little CPU: Paseo
   looked dead after a restart (2026-12-30; since 2.11 at least). So `scripts/build-server.mjs` builds the server into one file at pack
   time, `index.server.tsx`, whose imports are only Node's and the host's, at most `MAX_IMPORTS`. Paseo takes `index.server.ts`
   first, so the package leaves that out and ships it as `index.server.source.ts`, to read; an install from a folder or a
   repository has only the source and compiles it. Nothing is ever written over the source. No script packs this
   source with `--ignore-scripts`: that package has no server. Names stay as written and modules
   loaded on demand still are. Guarded by `tests/built-server.test.ts`, and on the real tarball, against this source, by
   `scripts/check-pinned-tree.mjs` (test:install).
