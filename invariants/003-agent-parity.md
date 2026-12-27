3. **Agent parity.** Every action the developer can take in Follow-up also has an agent tool that runs the same
   server path, or an exemption with a reason in `PARITY` (`server/agent-parity.ts`).
   - Writes return a dry-run plan first and run with `confirm: true` and the plan id.
   - Agent writes go into the inbox ledger as `agent:<id>`.
   - `tests/agent-parity.test.ts` reads the client's RPC imports and fails on a new RPC without an entry.
   - A tool takes the same fields and listed values in the bridge (`server/mcp.mjs`, which refuses a call before the
     worker hears of it) and in the worker (`TOOL_INPUT`). The same test compares all of them; a field only the worker
     takes on purpose is in its `WORKER_ONLY`, with why. 2026-12-27: `pr_batch`'s new label and assignee actions were in
     the worker alone, and six older tools had drifted the same way.
   - There are no human-only actions. Follow-up has no button for untracking a workspace or putting one on hold, so
     there's no tool for those either. The row menu's Archive workspace… sends Paseo's own archive request, which
     agents already make with Paseo's `archive_workspace` tool, so its `ROW_ACTIONS` entry is an exemption naming it.
   - An action reached through `find_action`/`run_action` counts as an agent tool, with the same plan/confirm, audit
     and role check (invariant 139).
