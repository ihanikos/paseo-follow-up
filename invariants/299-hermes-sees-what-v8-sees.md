299. **Hermes sees what V8 sees** (`hermes-sees-what-v8-sees`). The client the package ships runs the same on the
   phone app's Hermes as on web's V8. Paseo compiles a plugin's client from source and the phone evaluates it with
   Hermes without Metro, so block scoping is off there: every `let` and `const` is a `var`, and a closure made in a
   loop keeps the loop's last value (four did: the workspace view's tree reads and resource pins, New's Undo toast,
   the chat-seen retry). So the package ships `index.client.ts`, which Paseo prefers over `index.client.tsx`: the
   client bundled with Paseo's own externals and lowered by Babel's block-scoping transform (`scripts/build-client.mjs`,
   run by `prepack`, removed by `postpack` and gitignored, so it never shadows the source in a working tree; a packed
   install in the harness runs it). The same build minifies our own names and reads each external once into one
   namespace (`import * as _e2 from "react"`, then `var X = _e2.useMemo`), because Paseo's compile keeps names and
   spells `import_react12` at every use of a named import: 2026-12-16, the compiled client went from 3.07 MB to 2.28 MB
   (gzip 789 KB to 700 KB), an estimated 60 to 100 ms less compile at 4x CPU. Errors keep their messages; stack frames name
   minified functions (no sourcemap is loaded at runtime). `tests/client-bundle-size.test.ts` holds the compiled
   client to its budget (a PR its own growth, main `CLIENT_BUDGET`, invariant 1031) and fails on a named external import or an unminified name. Catch up draws each card and the whole screen inside `CardBoundary` (invariant
   189), and both report to the drop log (`section` `catch-up`). 2026-12-06, the developer on 2.7.0-beta.24 in the
   Android app: Catch up showed only "Plugin failed: Cannot convert undefined value to object" while web drew the same
   deck; the throw didn't reproduce on fictional data (the native stand-in, and Hermes 0.13 with block scoping off), so
   the boundaries' drop reports name it next time. They did: 2026-12-07, beta.28 in the Android app, question cards read
   "Cannot read property 'includes' of undefined", because the asking agent's composer came with no `prompt` though Paseo
   types it a string. So a host composer is typed as the host may really hand it over (`prompt` unknown,
   `shared/composer-text.ts`): every read of its text goes through `composerText` (`""` when missing), and a composer
   whose text isn't a string counts as no composer (Put in chat falls back to Copy, the reply box keeps its own words;
   `tests/composer-text.test.ts`, which also fails on a bare `.prompt` read in the client). Guarded by `tests/hermes-sees-what-v8-sees.test.ts` (the built
   entry has no `let` or `const`, imports only Paseo's externals, and is built at pack time; `CLIENT_EXTERNALS` equals the list the installed Paseo's compiler reads, `compileTarget` in its `compiler-build.js`, so a change there fails CI;
   a name only a newer Paseo has is allowed by name, `NEWER_PASEO_EXTERNALS`, and a client that imports it fails: 2026-12-29, 0.23.0 added `@getpaseo/plugin/server/authentication`) and
   `tests/catch-up-phone.test.ts` (the whole Catch up deck under the native stand-in; a card that throws is one line
   with Skip, reported, and the deck goes on; the inbox's rows keep one identity while it is off).
