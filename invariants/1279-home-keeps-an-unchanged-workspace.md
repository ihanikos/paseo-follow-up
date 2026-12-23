1279. **Home keeps an unchanged workspace** (`home-keeps-an-unchanged-workspace`). A rebuild of Home's model works out
   only the workspaces that changed. The list's copies are frozen (`view`, `client/live.tsx`), and within one tick of the
   minute clock an unchanged copy is asked at the clock reading it was first asked at (`steadyNow`, `shared/status.ts`), so
   `perSnapshot` answers its needs, line, chip, group and due time from before. A changed workspace is a new object and is
   asked now; the next minute asks every workspace again; the worker and agent tools pass no `minute` and always read the
   clock. What those answers read beside the workspace (review rules, handed-back PRs, reviewers) moves `rulesVersion`
   (`shared/rules-version.ts`), which empties them: a new module-level setting such an answer reads calls `rulesChanged()`.
   A workspace Paseo sends again with nothing a list draws tells no list (`put`, `client/home-data.ts`).
   2026-12-23, the developer: "make everything snappy and not laggy". On a big install every agent update worked out
   every workspace from scratch for the sidebar's count. Guarded by `tests/home-keeps-workspaces.test.ts` (task reads
   per rebuild are 0 for unchanged workspaces, the model equals a fresh one, a reviewer setting shows at once).
