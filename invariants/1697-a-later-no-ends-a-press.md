1697. **A later no ends a press that wasn't used yet.** (`a-later-no-ends-a-press`) An **Allow once** counts until its command
   starts, unless the developer says no to the same step on the same pull request after it: on any card for that step,
   whichever agent asked, in any workspace, also on one for several pull requests; or in their own words to that agent or
   one above it. Then the step is asked about again. A no that names one pull request leaves a press for another alone.
   A sentence that can't be read counts as a no where it names the pull request, as for an order; a yes, thanks or the order again doesn't.
   No later yes on another card brings the press back; undoing a removed card does. It counts from the press itself, not from when it
   was carried out, and a command that runs already goes on. Decided on 2026-12-30: the newest thing the developer said counts.
   In `StepGate.ended` (`server/pr-steps-gate.ts`), `TheirWord.saidNo` (`server/their-word-gate.ts`) and `StepPermissions`
   (`server/step-permissions.ts`); the parts are in [docs/prs.md](../docs/prs.md#the-shell). Guarded by
   `tests/pr-shell-guard.test.ts`.
