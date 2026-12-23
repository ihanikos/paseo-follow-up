79. **One ask, one item** (`one-ask-one-item`). Whatever makes an ask (`ask_question`, a `needs_you` decision or
   action, a blocked task), Needs you shows it once. A blocked task's card is shaped by what it asks (`taskNeed`): an
   action the developer takes and reports back gets a Done option (`TASK_DONE`), never "Write the decision". An action
   or decision `needs_you` points at the task cards it reports (named, or restated, with a lower bar for a card made during its turn:
   `taskCardsFor`), so the brief folds into the card (`needsYouBlock`) instead of standing beside it. A brief's ask is
   never hidden by a card it doesn't name or restate: an unrelated brief and a card made in the same turn are two items. The fold is the
   server's: `update_obligation` says nothing about the task's own card, so the agent reads zero extra words. An action
   card is answered by one Done button on every surface (`isDoneOnly`: no option to pick and then Send; one
   quiet Reply beside it, and Done sends no words), and a brief's Done on it answers the card, never a second "Done: …" message.
   2026-11-22, the developer: an Action brief and its task's card asked the same thing, the card as "Write the
   decision"; live, 7 of 9 open task cards sat beside an open brief from the same agent, none pointed at, and Done
   took two clicks. In review, a first draft folded the brief into any card made in the turn, so an unrelated
   "merge #5" ask vanished behind it; a hidden ask is worse than a duplicate. Guarded by `tests/one-ask-one-item.test.ts` and `INVARIANTS`
   ([docs/workspaces.md](docs/workspaces.md)).
