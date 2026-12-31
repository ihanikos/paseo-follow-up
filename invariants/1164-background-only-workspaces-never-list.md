1164. **Helper workspaces are background workspaces** (`background-only-workspaces-never-list`). An agent another
   plugin runs for itself (Paseo's `background: true`, or any `<plugin>.helper` label with any value, such as
   `smart-session.helper`; no plugin name is built into Follow-up) is never listed, and a workspace whose agents, live
   or remembered archived, were all such helpers is a background workspace: with Show background off (the default) it
   is not on Home, the sidebar view, Quiet, counts and badges, search or the Assistant's lists; with Show background on
   it lists, the developer's one way to see it. The rule is generic (the flag and the label's `.helper` suffix decide,
   never a plugin's name or paths): `shared/helper-workspaces.ts`. Follow-up remembers each workspace's kind when it
   first sees each agent (`helper-workspaces.json`, `server/helper-workspaces.ts`), so the shared helper workspace
   stays a background workspace after its helpers are archived. It fails toward listing: one real agent, live or
   remembered, or Follow-up tracking the workspace, makes it an ordinary workspace. Listed or not, such a workspace is
   never tracked, never Finished and never archived by Follow-up (Archive N, `archive_finished`, `finish_status`); the
   plugin that made it archives its own helpers. A followed workspace made with `background: true` around a real agent
   (invariant 111) is read for its own state and its Needs you row only: its rows are kept apart
   (`DirectoryRows.background`, `backgroundAgents`), so no ordinary list, count, search or discovery holds them; the inbox does, for that row (`server/inbox-directory.ts`). 2026-12-21, the orchestrator after Smart Session's publish-as helpers
   piled up as Quiet rows: "keep it generic (label + background), with no checks on Smart Session paths"; on review:
   Show background "takes away the only way to see them" otherwise, and "any label key ending in '.helper' counts".
   Guarded by `tests/helper-workspaces.test.ts` and `tests/followed-background-workspace.test.ts`.
