1228. **Every Linear server feeds the queue** (`every-linear-server-feeds-the-queue`). The Morning brief's sweep reads every
   server that matches the Linear recipe and is on in Settings → Connections, never the first one its host lists, and
   combines their issues into the one queue that AI priority reuses. A server matches by its tools' shape: one whose
   issue tools need an input the sweep doesn't send (a repository) is never swept, so it can't make a sweep partial. An issue is its organization and key
   (`issueId`, `shared/linear-queue.ts`): two connections to one organization count it once, and two organizations'
   ENG-42 stay two issues in the snapshot, the log, Needs you and its Remove. Each issue keeps the server that listed
   it (`source`), and its cursors, its lookup when it leaves, the developer's user id and a Start… use that server:
   whatever starts or retries an issue sends its link when it has one (`startOf`), and only a key typed into Dispatch
   reads the first server, as before. A name never depends on what else shares the key: a row's `ref` and a tracker
   note's are always the organization and key, so Remove, Undo and a re-read touch only their own issue. One server
   that fails, is cut off or stops being listed with nothing to say why keeps its last whole part (before any, what its last cut-off read gave) while the others refresh:
   its issues never read as left, the sweep says it is partial and names it, its row in Settings shows its own
   failure, the snapshot stays marked partial until a whole sweep, and opening the brief reads again once that
   server's own last whole read is old, or a server turned on since has none, at most once in `QUEUE.retryMs` while it can't be read whole (with no snapshot yet, every open tries). Three things are told
   apart. *Off* is its switch in Connections, nothing else. *Removed* is said by what served it: mcpproxy's own list answers
   without it, or the MCP endpoint was taken out of Settings. Everything else is *no telling* (a missing command, an
   endpoint that is down, another host serving in its place, `claude mcp list`, which drops every connector when offline
   or signed out): the issues stay, for at most `QUEUE.logDays` days with a sweep (a pause doesn't count), and the server keeps a row in Connections to turn it off. A server turned
   off or removed takes its issues along without a line each, and their changes and raises, whatever the other
   servers' reads came to, so turned on
   again it brings back no old raise (every one off: an empty queue, never the old snapshot, and AI priority says off; a snapshot from before servers were
   kept is hidden then, not erased;
   a server turned off is out of every reader's queue at once, not at the next sweep, and is off also when no host can be asked; one that
   left is named by nothing kept, `also` included),
   a server's first whole read is never news, and an issue leaves only when its own server was read to the end. A
   server under a new name on the same account (the developer's user id there) carries its issues on, also when its first read there fails;
   one that was already there and never read whole keeps no removed server's issues. Retry shows its
   own server's new read, never an older sweep's error. What names an organization is only about its issue: a lookup
   or a link never takes another one's, and Remove on one ENG-42 leaves the Compass asks on the other. A workspace
   whose link names the organization has that organization's ENG-42 only (`holderOf`, invariant 95), its PRs on that
   key included: the other's raise reaches Needs you, Dispatch and Compass offer it, and AI priority
   lists it as not started. The limit: a workspace known by the key alone (a branch, a PR title, or a linked item no
   link vouches for: `byLink` absent, as on every item saved before it) counts for every organization with that key,
   because nothing says whose it is and a missed suggestion costs less than work started twice; linking the issue there
   settles it. What a check came to is remembered for what was asked: a key's "not found" says nothing about a link, and
   a link nobody here can confirm is read at most once a day (`isRejected`, `shared/linked.ts`), and a check that fails
   waits 1, 6 and 24 h and is then dropped, so neither uses up the other checks' budget. A server that doesn't have a
   link's organization says nothing about the link: one linked on purpose is kept unchecked and the reply says so, and
   it never replaces an issue linked with that key, or one that waits. A failed read says nothing about a link, and an
   answer with no link of its own is the link's issue only from a server known to have its organization (`answersLink`). A server's organization
   is known from its issues in the queue, else from any one issue asked of it when a link needs it (`QueueFile.orgs`: at most
   once a day, once an hour while that fails), so it needs no sweep and no switch, and that server's "not found" is final;
   a read that failed, or a server with no issue, is never "not that organization". What is refused, at once or after it waited, changes
   nothing that is kept, a removal it would take back included. A Compass source's label is never an organization.
   Dispatch's rule and history for a team key are not another organization's team's: once two have the key, a rule is for
   the one whose work is in its project; the other goes by its own history, and where whose it is can't be told (nobody's
   work is there, or as much of another's while the own history points elsewhere) Dispatch asks (`teamOrgs`, `resolveWhere`). An ask that names
   only the key is, beside asks that link their issue, an ask on each of those issues, settled once in `suggestions`;
   an old dismissal that names only the key never goes with one organization's. A link an agent only mentions
   never says whose a branch's key is. What a link seen in passing may do to a linked item is one rule on every path
   (`canSettle`): it never changes an item given a link or puts another organization's issue in the place of one linked
   on purpose, and it writes no URL Linear hasn't confirmed. A link or key given on
   purpose is linked the same way at once or after it waited for Linear (`LinkedService.attempt`): never dropped for one seen
   in passing, the developer's last word stands, and an agent's link never replaces, renames or borrows the name of what
   the developer linked, by link or by key, linked or waiting (`staysOver`, `waitsOn`),
   and calls that overlap on one workspace's key take turns. A link removes and keeps out only its own organization's issue (on a PR's page too), a Compass ask
   supersedes only an ask on the same organization's issue, and a PR's branch key opens an issue only when one
   organization can be meant. "Can be the same" (`mayBeSame`) is said of two mentions, never carried from one to a third:
   a mention with no link fits every organization, so a list is one organization's only when its links say so. A name or
   a link counts in any case. Whose issue it is comes from a link alone, never from a server's name in a `ref`: what
   another organization's server, title, raise or removal says is not about it, and one that takes another's place takes
   nothing of it. 2026-12, issue #1228: with two organizations behind one MCPProxy, the order it listed
   them in decided whose urgent issues reached the brief. Guarded by `tests/linear-sources.test.ts`.
