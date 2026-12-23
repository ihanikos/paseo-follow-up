1246. **A caller is the Assistant that runs now** (`a-caller-is-the-assistant-that-runs-now`). The Assistant's own
   workspace is never tracked, so a tool that acts on the caller's own workspace (`needs_you`, `show_card`,
   `request_secrets`) uses the Assistant's record instead. All of them ask one check, `assistantCaller`
   (server/assistant-caller.ts): the caller is the agent Follow-up runs as the Assistant now, never one that only carries
   its label. An earlier Assistant is refused and never takes the record over; another agent, a subagent of the
   Assistant included, takes the usual path with its usual refusals. What it asks for with `request_secrets` is a row on
   that record: its panel, its chat card and its sidebar row show the field, a restart keeps the row and sends the path
   to the Assistant that runs then, and the housekeeping never closes it as an archived workspace's. The value still
   goes only to its file (invariant 930). 2026-12-22: `request_secrets` was refused for the Assistant with "expected
   main agent not recorded", and the check was only the first of the places that never read its record. A phone
   that opens its chat brings up the panel for a secret as for a question (`assistantOpen`, shared/overseer.ts).
   Contributors were refused the same tool: `follow.agent-act` let them run only `make_main_agent` while their role lists
   more. It now reads the role's own list (`mayAct`, server/may-act.ts). Guarded by `tests/assistant-secrets.test.ts` and
   `tests/may-act.test.ts`.
