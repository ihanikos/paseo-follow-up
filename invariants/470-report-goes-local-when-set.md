470. **A report goes where the developer set it** (`report-goes-local-when-set`). Settings → General → Help names
   where Follow-up's reports go: GitHub issues, or a followed workspace on this host (`reportWorkspaceId`, read on every
   `report_issue` call; `set_report_destination` for agents). With a workspace set, the report keeps its interview and
   then becomes a private task there with a now trigger (`deliverLocalReport`, `server/report-local.ts`), sent to that
   workspace's main agent at send time through the normal batch path, never to a fixed agent id; nothing goes to GitHub,
   so there is no redaction or confirm, and the full record stays in `reports/local/`. The task's title and the message
   say it is private: never copy its names, titles or numbers into public text. `destination: "github"` still files
   publicly. A workspace no longer followed or archived reads as GitHub. Workspace agents get one sentence: report plugin
   bugs with the plugin's report tool, never `gh issue create` (`REPORT_LINE`, `shared/agent-text.mjs`); the tool's own
   procedure still comes only from its first call (invariant 11). 2026-12-14, the developer: their agents' Follow-up
   reports should land in their own Follow-up dev workspace, not on GitHub. Guarded by
   `tests/report-to-workspace.test.ts`.
