1199. **A Codex job is offered no tools** (`a-codex-job-is-offered-no-tools`). Codex has no single switch for its
   tools, and what it offers depends on its version, the model and the login, so our flags are never the proof: the
   request is. Before a job, `codexPlan` (`server/codex-tools.ts`) turns off what this Codex lists, runs the same
   command against a server on 127.0.0.1 and reads what the request offers, in `tools` and in the input, with a plain
   provider and with an invented ChatGPT login. The job starts only when both offer nothing; a tool refuses it (reason
   `unguarded`), with the tool's name and what to do. The check carries a fixed line, never the job's text or the
   developer's login, calls no model, and its answer is kept for an hour per Codex version, model, effort and
   model provider. A job on the developer's own model provider (1194) is checked with that provider's flags, without its
   key. A check
   that failed is no answer: it refuses that job alone, says the next job checks again, and is never kept; jobs
   sharing a check don't end with the one that started it. A new way to run Codex for a job goes through
   `codexRunner`, so it can't skip this. 2026-12-22: jobs ran without the shell tool only, and Codex still offered the
   model web search and others. Guarded by `tests/codex-job-tools.test.ts` (a stand-in Codex) and, on real CLIs,
   `scripts/check-job-tools.mjs`: the pinned Claude Code and Codex in `test:install`, the newest Claude Code, Codex,
   Pi and OpenCode in `check:newest-agents`.
