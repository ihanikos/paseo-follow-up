985. **Landed work closes itself** (`landed-work-closes-itself`). An agent's working or waiting task with `afterPrs`, no
   developer-timed trigger and no Slack reply to record closes when every PR landed (merged; in a repository with a
   release source, published in that release, invariant 985.6), the settle time (`settle_hours`, 6 h) passed since the
   last landing and the last agent write on it, and nothing else moves it: no agent at work at any depth below its
   owner or linked agents, no Session Guard hold, open question, check-back or outside wait (`taskBacking`, invariant
   978), no live check watch by those agents or on its PRs, and the agents' states were read (unknown never closes,
   invariant 7). A close is reversible (invariant 6: Reopen, and a new PR or question reopens it, 985.4). It ships in
   a dry run that closes nothing and logs each would-be close, why a due one waits, and for 7 days each kind of later
   work on it (`landed-closes.jsonl`); writes go on only after a 24 h live shadow at no more than 10% wrong closes and
   no wrong close with its agent still running. Switch: Settings → Agents → Keep tasks moving → Close a task once its pull requests are merged
   (`enable_landed_closes`, `set_feature`). 2026-12-16: the 38-day replay found landed tasks open a median 23 h and a
   p90 of 11 days; the developer, choosing this: "make sure every agent works better because of it and not worse".
   Guarded by `tests/landed-closes.test.ts`.
