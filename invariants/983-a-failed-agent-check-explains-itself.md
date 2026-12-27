983. **A failed agent check explains itself** (`a-failed-agent-check-explains-itself`, `a-dead-harness-login-is-named`,
   `a-harness-login-lasts`, `a-real-agent-check-keeps-the-session-text`).
   When a check that drives real agents fails, its evidence directory keeps each Claude transcript of the check's cwd
   and the tools each agent was given (`keepAgentEvidence`, `scripts/harness-agents.mjs`, under `<root>/evidence`), and a
   turn whose reply is the provider refusing the login fails at once naming the harness login and its login script
   (`agentAuthFailure`), never as an agent that skipped its tools. 2026-12-16: check-wait's adoption case failed on every
   local run with "its tool calls: []" while CI passed; the reason, "OAuth access token has been revoked", was only in a
   transcript under the harness login's config dir. Asked for as "Keep the agent's transcript and tools/list in the
   evidence dir on failure ... so the next failure explains itself." Guarded by `tests/harness-agents.test.ts`.
   The harness's Claude login is a one-year token in a file (mode 600, never a link), beside the saved login it replaces:
   that one died four times in 2026-12-16..24 and each time needed a person. Only the `claude` that `harnessEnv` puts on
   the run's PATH reads it, for an agent on that login's config dir, as it starts: it is in no config, log, report or
   check env, and the caller's own Claude tokens are stripped. Guarded by the same test file.
   A check's agent gets Follow-up's session text: a check adds its note with `promptWithNote` and never writes a system
   prompt of its own. Two checks did, and their agent was never told about `wait_for_checks`. Guarded by the same test
   file, and `check-wait-for-checks` asserts the agent was told.
