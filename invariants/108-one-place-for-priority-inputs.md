108. **One place for priority inputs** (`one-place-for-priority-inputs`). Everything AI priority reads is an input
   in one list, Settings → Connections → Connected (or `compass` / `set_compass` for agents): the Compass
   sources, then the Linear queue, DMs and mentions, the calendar, mail, review requests and Ask servers, each with its
   role. There is no second setting for the same input: who posts this week's plan is a source with Posts the plan,
   never a picker of its own, and the plan arrives with Compass's read (`MorningBrief.recordPlan`), read at once. The
   brief's tools stay one minor release as aliases. The move from the Morning brief tab carries every setting over once
   (`moveToCompass`): Find it for me's person and channels become a source (or join the same person's), and a name
   chat search can't find stays, by name, in `plan.unmoved` for Settings to show, so nothing is lost (invariant 7).
   2026-11-23, the developer: "fewer things to learn beats fewer PRs"; the plan's person was picked twice, once as a
   Compass source and once in the plan card. Guarded by `tests/compass-move.test.ts`.
