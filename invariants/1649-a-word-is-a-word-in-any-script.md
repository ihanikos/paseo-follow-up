1649. **A word is a word in any script** (`a-word-is-a-word-in-any-script`). People's text is split into words in one
   place, `shared/words.ts`, for every script, a word's vowel signs included. A text with no words (only emoji) says
   nothing, so it matches only the very same text (an option's whole label too): a question never replaces another one, a task never updates another
   one, and an agent is never picked by it. Chinese, Japanese and Thai write no spaces, so a clause is one word there and
   matches only when equal: a look-alike can be missed, never merged. Where a name is looked up (the Assistant's routing,
   look-alike issues: `nameWords`), a Latin name written against another script ("API認証") counts as that name alone, once. A pointer ask ("Waiting on Q30") written in
   another language keeps its own card: one card too many, never a request lost. 2026-12-30 (#1641): "Answer Q30, then
   merge the release" kept its card in English and was lost in Hebrew, Korean and Russian. Rules that look for a second
   request by its English words (`shared/outdated-asks.ts`) keep the ask when it has another script there. Guarded by
   `tests/words.test.ts`, which also names every split that still knows only Latin letters, with its reason.
