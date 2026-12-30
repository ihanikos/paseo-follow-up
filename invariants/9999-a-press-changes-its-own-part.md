9999. **A press on a setting's card changes only what the card names, on the settings as they are then.**
   (`a-press-changes-its-own-part`) Two cards about one repository's pull request settings can be open at once, and
   what the first press changed never stops the second. The press goes by the fields its card names, each from what to
   what: one that still has its old value is written, one that already has the new value counts as done. With a third
   value anywhere nothing is written, because a press is never half of what its card said. What the card doesn't name is
   neither compared nor written. Agents may never do more afterwards than the card said, in no place (`lets`, kept with
   the card), and the merge queue and who may change labels are looked at together, since a label can merge there. A
   card that shows a whole workflow, or one from before `lets` was kept, never does more than its text says. The save
   compares inside its own write, so two presses at the same moment are safe. Otherwise one new card takes the old one's
   place and says in a sentence what changed; when the same press fails twice for the same reason the card says so and
   points to Settings. Decided on 2026-12-30: one press is the answer to the card it is on. In `ownPart` and
   `saveWorkflow` (`server/workflow-words.ts`) and `CardActs.same` (`server/card-runner.ts`); the parts are in
   [docs/prs.md](../docs/prs.md). Guarded by `tests/setting-press-own-part.test.ts` and `tests/card-acts-list.test.ts`.
