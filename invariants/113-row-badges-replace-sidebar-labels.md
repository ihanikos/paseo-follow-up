113. **Row badges replace sidebar labels** (`row-badges-replace-sidebar-labels`). On a Paseo that draws plugin badges
   on sidebar workspace rows (0.17.1 or later, read once from server_info's version: `hostAtLeast` in
   `server/host-features.ts`), Follow-up writes no workspace label: Done is the client's row badge (`client/row-badges.tsx`,
   `shared/row-badges.ts`: CircleCheck, `success`, shown where Home shows the workspace as Done), and a Done label the
   worker wrote before the upgrade (`managedDoneLabel`) comes off once. On an older Paseo, a 0.17.1 prerelease or an
   unreadable version, nothing registers on the client and the Done label stays. One badge item per signal the
   developer would switch off on its own in the Show menu ("Follow-up: Done"), never one per label. The badge reads the
   live store and the inbox the pill and Home already share, so it adds no poll, no request and no daemon write.
   It never shows while an agent of the workspace has an ask open, put off with Later included (2026-12-28: a workspace
   read "Finished" beside an agent that asked to run a command); a finished turn or a merge is news and keeps it. Trade-off: an app
   older than 0.17.1 on a newer daemon shows neither. Guarded by `tests/row-badges.test.ts` and
   `tests/row-badges-client.test.ts`.
