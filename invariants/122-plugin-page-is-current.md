122. **The plugin page is short and current** (`plugin-page-is-current`). Paseo's plugin listing shows
   `paseo-plugin.json`'s description and `OVERVIEW.md`. The description is one line, the same in `package.json` and
   `paseo-plugin.json`, and opens with README's "Every agent, one inbox."; `OVERVIEW.md` is a page read in under a
   minute (at most 550 words): what Follow-up is, its main features, how it updates, install and requirements, with no version-tagged
   labels ("(1.4 beta)"), no "beta" tags, no file names, state files or internals. The full data-access statement is
   `docs/data-access.md`. 2026-11-26, the developer, on the listing: "Seems too long and not the newest". At 2.4.1
   OVERVIEW still said "(1.4 beta)", led with repair batches, and had nothing on Dispatch, Compass, PR statistics or
   other providers, and the two descriptions differed from each other and from README. Root cause: OVERVIEW doubled as
   the data-access statement, so every feature added its data paragraph and nobody owned the pitch, and no release
   step reread it. Guarded by `tests/plugin-page.test.ts` and docs/releasing.md's stable checklist.
