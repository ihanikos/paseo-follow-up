1231. **Later goes where the need is** (`later-goes-where-the-need-is`). A Later puts off what the row asks: the agent's
   inbox flag when it has one, else the workspace's own needs (a merge, a hold, repairs, a question with no flag). One
   rule says which, `laterTarget` (`shared/attention.ts`), and one path writes it, `putOff` (`client/row-actions.ts`),
   for the row menu, Catch up and the Later command. With nothing to put off Later is disabled, never a press that does
   nothing; one the host refuses is a toast and never counts as "for later". The agent tool `snooze`, on an agent whose
   workspace is what waits, names `snooze_workspace`. 2026-12-23, a user reported it: Later on a merge card in Catch up
   counted the card as saved and sent an agent snooze, which the inbox drops for an agent with no flag, so a refresh
   dealt the card again. Guarded by `tests/later-goes-where-the-need-is.test.ts`, which also fails on a client file
   other than `client/row-actions.ts` that sends an agent snooze without the flag's own controls around it.
