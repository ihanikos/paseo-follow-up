242. **Off means fully off** (`off-means-fully-off`). Every switch that takes a Follow-up feature away takes all of it:
   nothing drawn, no background work, no model calls and no words to agents for that feature, and a switch that can't
   be read means on (invariant 7). Summaries (`enable_summaries`): `AboutService` answers `off` to every read and
   starts no job, on open, ahead of time (the 10-minute pass doesn't even list Needs you), on Rewrite or an agent's
   wait, nor one already collecting when it was turned off; no client reads `follow.workspace-about`, the panel's
   Summary row and the row menu's Rewrite summary are gone, `workspace_about` joins `FEATURE_TOOLS` (never listed,
   refused on call), and no saved sentence reaches Compass's index or Rename (the new workspace view, invariant 220, shows the goal and never reads a Summary). Cards in the chat (`enable_chat_cards`): the
   worker appends no brief card to any chat (a brief that arrives while off is dropped, never held to arrive later),
   Follow-up's timeline transformers leave Paseo's own rows, and a card appended earlier draws nothing; Needs you, Home
   and the pill still show everything. The composer pill (`enable_composer_pill`) registers nothing with Paseo, and a
   Display value read before the button layer subscribed decides from the first registration (2026-12-03: it started
   on, so a kept document saying off could flash the pill). The switches live where what they touch lives: Settings →
   Display → Chats (the pill, Cards in the chat, Ask agents to say what they need, Screenshots and reports from agents,
   Keep the questions you ask), Sidebar (sidebar rows), Opening (header button) and Home and the sidebar list (Needs you), and Settings → Agents for
   jobs that spend model usage on their own, each with its cost in plain words (`ROLE_COST`; under the job's model). Every one is a Display
   field, so agents set it with `set_display`, and every field defaults on, so upgrades keep today's behaviour.
   - **One switch per big feature** (`one-switch-per-big-feature`): how off is reached for a big feature. Each big
     feature (Dispatch, Compass, the Overseer, AI priority, Summaries, Progress runs, Wait for background jobs) has one
     switch, in the registry `shared/features.mjs`, stored in the field it always had (two new Display fields,
     `enable_dispatch` and `enable_compass`; never a second switch for one feature). Its settings and records are kept
     and on again restores them. Every gate asks the switch through the registry (`gate("<feature>:<what>")` on the
     worker, `useFeatureOn` on a screen), live without a reload. Settings (the first card of the feature's section, the
     rest drawn only while it is on), the usage page and the agent action `set_feature` (planned and confirmed) write through one
     RPC, `follow.set-feature`. `follow.features`'s contract takes its ids and categories from the registry
     (`FEATURE_IDS`, `FEATURE_CATEGORIES`), never a list of its own: a hand-written category enum missed Pull requests'
     "following", and the screens' read failed its own schema on every call (2026-12-09,
     `tests/features-contract.test.ts`). 2026-12-05, the developer: "make it easier to turn off and on completely big features in
     follow-up, like dispatch and compass - I imagine a single toggle at their sections in the settings turning them on
     and off completely" ([docs/settings.md](docs/settings.md#feature-switches)).
   - **A part is off while its switch is** (`part` in the registry). Keep tasks moving (`enable_keep_tasks`) is over nine
     task features that each keep their own field and gates: off stops all nine, on again brings back only the ones that
     were on, and `set_feature` refuses to turn a part on while its switch is off.
   2026-12-03: a user asked how to switch Summaries off, and neither the Summary nor the chat's brief card had a switch. Guarded by `tests/off-means-fully-off.test.ts` (the registry covers every gate, off stops work and surfaces, on restores), `tests/about.test.ts` and `tests/brief-timeline.test.ts`.
