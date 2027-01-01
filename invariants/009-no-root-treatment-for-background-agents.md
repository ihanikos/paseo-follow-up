9. **No root treatment for background agents.** A Paseo 0.16 `background: true` agent is another plugin's helper.
   Follow-up gives it no tools, no Wait, no `needs_you` or Stop-hook nudge, no inbox rows and no directory row
   (`server/background-agents.ts`, `tests/background-agents.test.ts`). On 0.15 the field is absent. At session open the
   request's own flag decides (`checkOpen`): Paseo has no snapshot of a brand-new agent yet, so a helper's first session
   once counted as a root agent's and its workspace was followed (2026-12-21). The main agent of a followed
   background workspace is the exception for the inbox alone: the developer follows it, so it has a row and its own
   turns count there (`isRowless`, `tests/followed-background-workspace.test.ts`).
