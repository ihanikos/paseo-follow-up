1301. **Paseo's sidebar comes back** (`paseo-s-sidebar-comes-back`). Follow-up closes Paseo's own sidebar only while
   the Pull requests page is open and its Display choice is on (the default; off is saved as `shown` and stays off),
   and it opens again only what it closed itself. A sidebar the person opens on the page is theirs for that visit; one
   they had closed stays closed. A page kept mounted behind another screen counts as left, and neither a reload nor a
   quit with the page open leaves the sidebar closed for good. With no button to press, one that doesn't say whether
   it is open, or a phone's width, nothing happens. 2026-12-23, Tom: "can follow-up minimize the paseo sidebar when
   opening the Pull Requests page?". 2026-12-27, on by default: "make that the default". Until the settings are read
   nothing moves, and a host on 2.11, which can't keep `shown`, never undoes it. `shared/sidebar-hold.ts`,
   `client/paseo-sidebar.ts`. Guarded by `tests/paseo-sidebar.test.ts`.
