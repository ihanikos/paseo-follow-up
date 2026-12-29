1027. **Translator notes never ship in the client** (`translator-notes-never-ship`). Each UI string is
   `[English, note]` (`shared/text/<area>.ts`) and the note is for translators only. The note stays in source, where
   `npm run i18n:export` reads it, and the packed client never carries it: `scripts/build-client.mjs`
   (`stripTranslatorNotes`) loads every area file with each leaf cut to `[English]`, and a leaf that isn't two plain
   strings fails the build rather than ship its note. Nothing in the client reads `textNotes()`. 2026-12-17: the
   compiled client carried all 1,303 notes, ~150 KB raw and ~28 KB gzip of its 2.46 MB. Guarded by
   `tests/client-bundle-size.test.ts` (no note in the compiled client, every English string still in it, stripped
   tables keep their English, a leaf not written in place as two plain strings fails); the client's budget stays where it was, since the per-PR delta
   check judges each PR's growth. The worker's bundle still holds the notes: Paseo compiles `index.server.ts` from
   source, so no Follow-up build step runs there.
