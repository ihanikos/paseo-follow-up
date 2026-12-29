1594. **No report without the names to hide** (`no-report-without-the-names-to-hide`). A report to GitHub, and the sheet's
   Open on GitHub link, first read which repository names and titles to hide. When that read fails there is no plan, no
   issue and no link, and one line says why and that nothing was filed. A failed read is never taken for an empty list,
   in the kit's module (`server/report-issue/`) or in the adapter: `redaction`, `workspaceSubject` and the read of where
   reports go all throw, and so do the two reads of a workspace's agents (the directory, and `AgentRecords.titles` with the
   archived ones): a report about a workspace hides their titles, but for one or two everyday words. A plan is only made after a good read and keeps the text it showed. A plugin without a
   `redaction` hook has no names to hide. Guarded by `tests/report-needs-the-names.test.ts`.
   2026-12-29, asked for as: a report never goes out when the names to hide couldn't be read; it refuses, with one line
   that says why. The same day: a workspace's agent titles are among those names.
