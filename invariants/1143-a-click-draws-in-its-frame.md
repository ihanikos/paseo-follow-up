1143. **A click draws in its own frame** (`a-click-draws-in-its-frame`). What a developer's click changes on screen is
   drawn in that click's frame: never after a request, a feed push, a poll or a refetch, and never behind a render
   that could come a frame later. A click whose result needs a large mount (Home's first row select, a phone row's
   tap) commits a cheap first frame (the row's highlight and the pane's bare surface, never a header of its own that could shift when the real one lands) and mounts the rest right after through
   `InItsFrame` (`client/in-its-frame.tsx`, React's deferred value, keyed by what was picked). 2026-12-21, the
   click-timing audit (task ead72c6f, `--only snappy`): the first select drew nothing for about 165 ms, a phone tap for
   190 to 250 ms; after, 27 to 61 ms. Later PRs of the same audit bring writes under it (optimistic or pending before the
   request). Guarded by `tests/a-click-draws-in-its-frame.test.ts` (the first frame commits before the whole renders;
   Home's detail pane mounts only through `InItsFrame`).
   Amended the same day (F1 of the audit, rows 14-20): a move that changes a workspace's own fields draws on the click
   the same way removals do (invariant 202). The row menu's Mark important / Not important, Later and Bring back on a
   workspace, Make main agent, Resume Follow-up and Stop following, and the panel header's Auto-send switch put a patch
   in `client/pending-patches.ts` before the request (`runAction`'s `optimistic`, `patchNow`), and every surface reads
   its workspaces through `withPendingPatches` (`shared/optimistic-patches.ts`), applied by the live store and
   `useWorkspace` beside the removals and the answers in flight. Each patch is what the server writes for the same
   input (`controlWorkspace`); a reply confirms it and it stays drawn until the server's copy shows it
   (`settledPatches`, at most `CONFIRMED_KEEP_MS`), a refusal drops it and the toast says why, and a newer patch of
   the same key is never confirmed or dropped by an older request. Stop following also withdraws Follow-up's flags on
   the workspace's agents from the inbox store's rows on the click (`withoutEndedFacts`, the agents `liveFacts` would
   end, invariant 1142), until the worker's rows no longer carry them (`settledFollows`), judged only by an
   inbox that had those agents' rows (`heldFollows`: another host's never did). The patches live on the page, shared by
   every host's copy of Follow-up like the removals, so a merged list draws a move any host's copy ran. Pin / Unpin and a rename patch
   Paseo's own row in Follow-up's lists (`PASEO`, `createPaseoWorkspaces`'s `get` and `all`), settled by Paseo's
   copy. A click never refetches every query: `invalidateQueries` always names what changed. 2026-12-21, the audit:
   Mark important ~805 ms and the Auto-send switch ~895 ms at a 300 ms round trip; Stop following left the row for
   seconds. Guarded by `tests/workspace-patches.test.ts` and `INVARIANTS` (`a-click-draws-in-its-frame`).
   Amended 2026-12-22 (the audit's guard): `tests/click-guard.test.ts` reads every write a click can start in `client/`
   (`useMutation`, `runAction`, `runUndoable`) and fails one that is neither optimistic nor shows its own pending state,
   unless the test lists it with what draws it. Two lists there hold what still waits (writes that draw nothing, setting
   controls that are off until the reply) and only shrink. Settings → Connections (the Compass sources' switches, During the
   day, Issues nobody's on, the built-in inputs, this week's plan, When) and Shipping PRs (the rule, a repository's
   workflow and merge queue, a workflow's fields, setup's step) show a pick on the click through `useOptimisticSetting`;
   what they show is what the server's own rule writes (`client/settings-shown.ts`, `tests/settings-shown.test.ts`), and
   a pick only the server can work out (a new or edited source, a pasted link, a new workflow) shows its button busy.
   A control that stays usable while it saves can send a second change before the first lands, so the server applies
   each change to the file inside its write, never to a copy read before it, and in the order the changes arrived when
   it has to read something first (`server/in-turn.ts`): off then on ends on.
   What such a control saves is what it showed, whatever else is still saving: workdays equal to the zone's usual week
   are saved as "follow the zone" only once the zone is known (`settingUnsettled`), else as the days themselves
   (`tests/workdays-while-zone-saves.test.ts`).
   F6 of the same audit: Home → Pull requests drew its rows only after the page's read (203 ms at 0 ms RTT, 452 ms at
   300 ms). The page's last read is kept through the last-known seam (`client/prs-kept.ts`: only what the rows and
   header draw, per host with several) and drawn in the first frame while the read runs, with its age on the "Updated
   … ago" line. A kept copy never acts (invariant 489): a press on it is held, drawn as pending on the
   click, and runs once when the server's read lands, only if its PR is as it was pressed (`offerOf`: head, base, the
   same offer); one that changed, or a read that fails, does nothing and says so (`tests/prs-held-press.test.ts`). A
   section edit is drawn at once and saved then; a PR opened from it opens at once, and its read mark is sent when that
   read lands. The pane's own writes (a review, a thread, Add to repairs) are not the list's: the server checks each against
   the PR as it is now, so they run at once. The kept list stays up until a read that finished: a worker still on its
   first read never replaces it. Only a list that was read is kept: never a starting worker's, nor an empty one beside
   an error or a limit. Guarded by `tests/prs-last-known.test.ts`.
