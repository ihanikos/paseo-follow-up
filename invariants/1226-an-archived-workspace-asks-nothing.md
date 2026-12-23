1226. **An archived workspace asks nothing** (`an-archived-workspace-asks-nothing`). While `workspace.archived` is set no
   question of the workspace is open: `settleAsks` (`server/questions.ts`), which is `Store.normalize`, closes the open
   ones with `ARCHIVED_REASON` on the commit that archives it and at load, and opens those same ones again when it is
   unarchived. A question answered, withdrawn or dismissed before stays as it was, and no agent is woken or sent
   anything. An answer from a card still on screen is refused by name (`archivedAnswerError`, a moot error), so the card
   says the workspace was archived instead of "not sent". 2026-12-23, a user reported it: a scheduled run asked, ended
   and was archived; Needs you hid its question, but it stayed open for good, and an answer from a card still on screen
   failed with only "Q1 not sent". Guarded by `tests/archived-workspace-asks-nothing.test.ts`.
