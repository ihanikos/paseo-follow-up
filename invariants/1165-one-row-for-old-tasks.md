1165. **One row for old tasks** (`one-row-for-old-tasks`). An open follow-up task with no change for the setting's days
   (Settings → Agents → With your agents → Ask about tasks untouched for: 1 week, 2 weeks, 30 days, 60 days or
   Never; 2 weeks by default) joins one Home-level Needs-you row, "3 tasks: still needed?", never a row of its own: every quiet task
   of every followed workspace on the host is in that one row and it counts once. A change is any agent write (every
   status move goes through one, `updatedAt`), a new ask (`blockedAt`), a trigger that went out (`trigger.sentAt`), an
   outside wait, a link, an audit line or a Keep (`kept`); an armed trigger that never fired is no change, so
   deploy-armed tasks are asked about too, and a task saved before 2.9 (no time on record) is quiet from the start.
   Review opens the row: each task shows its title, its workspace and how long it has been quiet, with Keep (quiet for
   another period) and Drop (waived with a note). While Landed work closes itself writes (not its dry run), a task it
   may close (`closable`, every PR merged) is left to it. The row, `still_needed` and `keep_or_drop_task` read one
   function (`quietTasks`, shared/still-needed.ts). Its x hides the row for two weeks or for good (1165.3). The setting is `set_question_mode still_needed_after` (planned). Nothing here archives
   anything. 2026-12-21, the orchestrator for the developer: "a task with no change for N days ... joins ONE Needs-you
   row: \"3 tasks: still needed?\"", and the 12-21 audit: 16 workspaces were held open only by tasks 5 to 45 days old.
   Guarded by `tests/still-needed.test.ts`.
