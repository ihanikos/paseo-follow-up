1450. **An ask closes only on a fact** (`an-ask-closes-only-on-a-fact`). Follow-up closes an open ask by itself only when a
   fact settles all of it: every PR it names merged, one of them after it was asked; its task dropped as not needed; the very same question
   answered in another workspace. Doubt keeps it, however old: a PR closed without merging, a number that could be two
   repositories', words that may ask for more ("check production after #12 merged"), a question whose task was marked done.
   Every close says why, is listed for a week with Undo, and an ask brought back is never closed by Follow-up again. It
   sends no agent anything and loads none. It ships in dry run (`outdated_asks.dry_run`, on by default): each verdict is
   logged to `outdated-asks.jsonl` and nothing changes. 2026-12-27, the developer: "there shouldn't be outdated needs you
   items at all". Guarded by `tests/outdated-asks.test.ts` and `tests/outdated-closes.test.ts`.
