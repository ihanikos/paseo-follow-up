1479. **An ask says what it replaces, and its asker can close it** (`asks-say-what-they-replace`).
   `needs_you` and `ask_question` take `replaces: ["Q3", "Q7"]` (`replacedBy`): those cards close when the new ask is
   made. An answered one is refused before anything changes, so an answer is read, never closed over; when the
   developer had dismissed the new question, nothing took the old ones' place and they stay open. Both replies name
   every ask that is still open (`stillOpenNote`), a put-off one left out until it is due. The Assistant closes its own
   asks with the tools any agent has: `record_answer` and `withdraw_question` find its record through `onOwnAsks`, for
   the Assistant that runs now only. A question tool given the Assistant's workspace names the right id
   (`askWorkspaceRefusal`). The Assistant's per-turn list names only tools that take its own asks. Before, every one of the
   three closing tools refused the Assistant, so its answered asks stayed under "Asks you". Guarded by
   `tests/asks-say-what-they-replace-worker.test.ts` (the real worker's handlers) `tests/asks-say-what-they-replace.test.ts`
   and `tests/assistant-sees-its-asks.test.ts`.
