1212. **A helper asks for its mode on purpose** (`a-helper-asks-for-its-mode-on-purpose`). Every place Follow-up starts an
   agent (the Assistant, Dispatch, `start_workspace`, recovery, a report's workspace, a one-shot job) takes the
   permission part of its config from `launchConfig` (`shared/launch-mode.ts`), through the worker's `helperLaunch`. A
   mode the developer picked is the one asked for; Claude Code and Codex, custom ones too, get what their path chose and
   nothing more; any other provider gets a mode its catalog lists, never one that skips its prompts, and ACP agents and
   OpenCode get `auto_accept: false` unless the developer turned it on in Paseo's config (never for a one-shot job).
   Nothing is invented: a mode the provider doesn't list, or `auto_accept` on a provider without it, is a launch Paseo
   refuses. Settings names and saves the mode a launch really asks for, from the worker's catalog row (`base`), so a custom
   Claude Code, Codex or OpenCode reads as what it is, never as its id. A mode never makes a provider a guarded one (invariant 81). 2026-12-22, a bug report: helpers on an ACP
   provider were started with no mode and Auto Accept on, so they approved their own prompts with nobody watching.
   Guarded by `tests/launch-mode.test.ts`, which also fails when a new place starts an agent
   ([docs/ai-roles.md](../docs/ai-roles.md)).
