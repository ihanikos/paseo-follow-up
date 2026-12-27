333. **The sidebar count shows once** (`the-sidebar-count-shows-once`). The Needs-you count sits on one sidebar row:
   Catch up while its row is on, Follow-up's otherwise (`countRow`, `catchUpRowOn`), never both. Every place that shows
   it reads the same Home counts (`useHomeCounts`, invariant 249), setup's picture of the sidebar included, never the
   inbox's own row count (which counts rows the sidebar doesn't). With nothing to catch up on, the Catch up row stays
   without a count and opens Catch up's "Nothing needs you" end. Guarded by `tests/sidebar-rows.test.ts`.
