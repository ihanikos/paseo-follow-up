1450. **An ask closes only on a fact** (`an-ask-closes-only-on-a-fact`). Follow-up closes an open ask by itself only when a
   fact settles all of it: every PR it names merged or closed, one of them after it was asked, and nothing else is asked; the pull request of a card
   for an agent's own step over since it was asked; its task dropped as not needed; the very same question answered in another workspace. Whose approval it wants ("get Dana or Lee to
   approve #12", never "get access to approve #12") and a PR's own title or words that only say how those PRs go in are no second thing; a sentence with any other word may be one, and so may one about something but the PRs, or for after the merge. A closed PR counts only as just read. Doubt keeps it, however old: a number that could be two
   repositories', words that may ask for more ("check production after #12 merged"), a question whose task was marked done.
   An agent that then says it is done hears that its ask is still open, and why (`an-ask-can-be-taken-back`).
   Every close says why, is listed for a week with Undo, and an ask brought back is never closed by Follow-up again. It
   sends no agent anything and loads none. Each verdict is logged to
   `outdated-asks.jsonl`; with the dry run on (`outdated_asks.dry_run`, off by default) that is all that happens. 2026-12-27, the developer: "there shouldn't be outdated needs you
   items at all". Guarded by `tests/outdated-asks.test.ts` and `tests/outdated-closes.test.ts`.
