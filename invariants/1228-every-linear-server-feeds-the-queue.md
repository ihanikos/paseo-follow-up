1228. **Every Linear server feeds the queue** (`every-linear-server-feeds-the-queue`). The Morning brief's sweep reads every
   server that matches the Linear recipe and is on in Settings → Connections, never the first one its host lists, and
   combines their issues into the one queue that AI priority reuses. A server matches by its tools' shape: one whose
   issue tools need an input the sweep doesn't send (a repository) is never swept, so it can't make a sweep partial. An issue is its organization and key
   (`issueId`, `shared/linear-queue.ts`): two connections to one organization count it once, and two organizations'
   ENG-42 stay two issues in the snapshot, the log, Needs you and its Remove. Each issue keeps the server that listed it
   (`source`), and its cursors, its lookup when it leaves, the developer's user id and a Start… from the queue use that
   server; a key typed into Dispatch reads the first server, as before. One server that fails, is cut off or stops being
   listed while still set up keeps its last whole part while the others refresh: its issues never read as left, the sweep
   says it is partial and names it, and its row in Settings shows its own failure. A server turned off or removed takes
   its issues along without a line each (every one off: an empty queue, never the old snapshot), a server's first whole
   read is never news, and an issue leaves only when its own server was read to the end. A server under a new name on the
   same account (the developer's user id there) carries its issues on. Retry shows its own server's new read, never an
   older sweep's error. What names an organization is only about its issue: a lookup or a link never takes another
   one's, and Remove on one ENG-42 leaves the Compass asks on the other. 2026-12, issue #1228: with two
   organizations behind one MCPProxy, the order it listed them in decided whose urgent issues reached the brief. Guarded
   by `tests/linear-sources.test.ts`.
