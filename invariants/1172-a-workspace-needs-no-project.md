1172. **A workspace needs no project** (`a-workspace-needs-no-project`). A workspace with no project (Paseo 0.22,
   `projectId: null`) is followed by default and enrolled, tracked, listed and filtered like any other, and its agents'
   tools work. No code path needs a project, or Paseo's project list, to know a workspace. Paseo hides these workspaces
   and their agents from a client that doesn't declare `projectless_workspaces`, so both of Follow-up's ways to read
   Paseo see them: the worker's client declares it (`WORKER_CAPABILITIES`, `server/daemon.ts`), and every handler gets
   the plugin API through `wholeServer` (`server/whole-paseo.ts`), which asks the worker's client again when that API
   answers "none" for an agent or a workspace, and creates a workspace without a project on it (the plugin API is refused:
   2026-12-23, a live start_workspace run). Whether one is followed reads its own project id (`projectFollowed`,
   `shared/settings.ts`), with one No project switch in Settings → Agents. Every surface that names a project says
   "No project" (`projectLabel`, `shared/project-label.ts`), Paseo's own words.
   2026-12-21: agents in a workspace with no project got "Cannot locate the caller's workspace" from every tool, and
   Follow-up never listed it. Guarded by `tests/projectless-workspaces.test.ts` and, on a real daemon,
   `scripts/check-projectless.mjs`.
