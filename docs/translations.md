# Translations

Follow-up's UI text goes through one layer, `shared/i18n.ts`, in the language of its own Language setting
(invariant 199). Phase 1 converted the moves (Sign off, Sign off & next, Later and its times) and the setting itself;
step 3 (issue #461) moves the rest of the UI to keys, one area at a time. Only English ships today.

## Why Follow-up has its own setting

Paseo's app offers its own list of languages, and the plugin SDK's `useTranslation` resolves a plugin's text in the
app's language, so a language Paseo doesn't offer would never show. Follow-up's Display field `language` is `app`
(Same as Paseo, the default) or any language Follow-up ships. The client reads the app's language from the host's
`client.i18n` (Paseo 0.16's translation runtime: `locale`, and `subscribe` for a change while the app runs), handed to
`setAppLocaleSource` in `index.client.tsx`. Components read it with a plain `useSyncExternalStore` (`useAppLocale`), and
⌘K items and the row menu read it directly (`textNow`). It is never read through the SDK's `useTranslation` hook:
that hook used to be called inside try/catch, and a throw from it shifted every later hook's slot (invariant 303).
Paseo 0.15 has no `i18n`, and a read that throws reads as no language, so Same as Paseo reads English there.

Settings → General shows the Language row only once a second language ships (`languageRowShown`): with English alone
it would be a picker with one real choice. The setting, `display_settings`/`set_display` and the lookup exist either
way. `scripts/screenshots.mjs --only i18n` renders the row by handing the page a bracketed pseudo-locale
(`__FOLLOW_UP_RENDER_LOCALES__`, read by `localesNow`); nothing in the product sets it.

## The layer

- Text lives in one file per area, `shared/text/<area>.ts` (Home, Needs you, the workspace view, Pull requests,
  Settings, cards, Dispatch, Compass, onboarding, the rest of the app, and `common` for words with one meaning
  everywhere). Each key is `[English, note]`: the note tells a translator where the text shows and what it does.
  An area is declared `texts(() => ({ ... }))`: the table is built on first use, never when a module loads, because
  the worker imports `shared/i18n.ts` for a few strings and must not evaluate the UI's text at start
  (`text-tables-load-on-first-use`, invariant 2). `shared/i18n.ts` registers every area in `AREAS` and splits them
  into `englishText()` and `textNotes()`; an area's top-level keys are its namespaces (`home.*`), and two areas never
  share one.
- `englishText()` is the source. Keys name a meaning, not a word: `moves.later` is the move, `moves.laterStatus` the
  status the pill shows after it, so a language can word them apart. Every key has a note in `textNotes()` (where it
  shows, what it does); the test fails on a key without one. Notes stay in source for `npm run i18n:export` and never
  ship in the client: the packed client cuts each leaf to its English (`stripTranslatorNotes` in
  `scripts/build-client.mjs`, invariant 1027), so nothing in the client may read `textNotes()`. The worker's bundle
  still carries them, since Paseo compiles `index.server.ts` from source.
- Keys ship short (`text-keys-ship-short`, invariant 1092). The packed client gives every leaf key a short id
  (`textKeyIds`), flattens each area's table to `{ <id>: English }` and rewrites every literal key in client code
  to its id (`shortenTextKeys`, both in `scripts/build-client.mjs`); a plural form is its base's id plus `_one` /
  `_other`, so `t("x.count", { count })` still finds it. A key written as a template (`issues.decision.${d}`) becomes
  a lookup over the keys it can spell; a key built with `+`, or a template that starts with an area's name and spells
  no key, fails the build. So in client code: write each key as one literal or one template, and read text through
  `t()` by key, never through `englishText()`'s nesting (`englishText().settings.x`), which the packed client
  flattens. Source, the worker and `npm run i18n:export` keep full keys. A shipped translation (`LOCALES`) must go
  through the same rewrite when one is added; today only English ships, and a render run's extra locale
  (`__FOLLOW_UP_RENDER_LOCALES__`) works only in a directory install, where nothing is shortened.
- `LOCALES` holds every shipped language in the SDK's `defineTranslations` resource shape (nested strings, `{{name}}`
  placeholders, `_one`/`_other` plurals); `tests/i18n.test.ts` loads them through the SDK to keep them compatible.
- `translator(locale)` looks a key up in `pt-BR`, then `pt`, then English, key by key, and never shows a raw key.
- Client code reads `useText()` (`client/i18n.tsx`); pure code takes a `t` (`rowMenu`, `laterChoices`), English when
  absent; `textNow()` serves code outside React.
- Agent-facing text (tool descriptions, hook text, `set_display`'s help) stays English and never goes through it.
- The packed client keeps each English string but strips its translator note at build time. Notes stay in
  `shared/text/` and the generated translator export; phone bundles carry only the UI text.

## Converting text, and the guard

`tests/i18n-guard.test.ts` runs `scripts/i18n-scan.ts` over `client/` and `index.client.tsx` and holds each file to
its count in `tests/i18n-baseline.json`. A file at 0 (converted, or new) stays at 0, and no file may gain hardcoded
text, so new UI text goes straight into an area file. What the scan counts: JSX text; a string in a JSX attribute or a
text prop (`title`, `label`, `accessibilityLabel`, `placeholder`…); a word-like string inside a JSX expression; a
`label:`/`title:`-style property. Icon names, test ids, style values, CSS function strings (`min`, `max`, `calc`, `clamp`, `var`) and identifiers don't count.
`npx tsx scripts/i18n-scan.ts --show client/<file>.tsx` lists a file's hits.

Converting an area:

1. Move each string verbatim into `shared/text/<area>.ts` with a note. English output stays byte-identical: same
   words, spaces and punctuation. A template's values become `{{name}}` placeholders; an English plural
   (`n === 1 ? "" : "s"`) becomes `_one`/`_other` keys read with `{ count }`.
   Read a plural with `t(base, { count })`; its text and translator notes stay on the `_one`/`_other` keys.
2. Read it with `const t = useText()` at the top of the component, before any early return (invariant 303), or take a
   `t: Tr = english` parameter in pure code; `textNow()` outside React.
3. A word with two meanings gets two keys; a word used the same way everywhere goes in `common`.
4. Prove it: `npx tsx scripts/i18n-scan.ts --verbatim origin/main <files…>` lists every text a file lost that isn't
   an English string word for word (a sentence split around a component, or a plural, is fine; check those by hand).
   Source-reading tests that matched a literal (`title="Undo"`) now match its key.
5. Lower the file's count in the baseline (0 when done; leave the line, so parallel conversions don't touch the same
   lines), and run `npm run i18n:export` to check the locale files (its English output is never committed).
6. A shared/ module whose text the UI shows can opt into the guard by listing it in the baseline.

The app area now includes surface registrations, workspace headers, sidebar controls, toasts, shared interface
controls, Summary, recovery, Report an issue and usage. Registered command titles read `textNow()` when added;
components read `useText()` before early returns. Toast Open, Undo and Report actions carry a stable kind so their
behavior survives translated labels. The sidebar badge keeps its English agreement through `_one`/`_other` keys.

The Needs you area covers its inbox, question context, Your questions, row chips, row actions and workspace row menus. Shared row-menu and row-chip helpers accept a translator with English as the default, and both shared files are held at zero by the text guard.

Home’s chrome, workspace list, brief cards, Linear queue, daily message, Catch up and More context read
`home.*` keys from `shared/text/home.ts`. Their pure label helpers accept a translator and default to English;
agent-facing card references and persisted outcome markers keep their English meaning. Count-sensitive summaries
use plural keys, and keyboard controls that locate Home’s translated labels read the same keys as their buttons.

## For translators

`npm run i18n:export` (`scripts/i18n-export.ts`) writes `locales/en.json` (English in the resource shape a translation
copies) and `locales/en.context.json` (every string with its note), then checks every `locales/<code>.json` has only
keys English has, with the same placeholders. Both English files are generated and gitignored: run the export to get
them; `shared/text/` is the only committed English (two PRs adding strings used to conflict in both files). A missing key is fine: it shows in English. Shipping a language means
adding its file to `LOCALES` and its own name to `LANGUAGE_NAMES`.
