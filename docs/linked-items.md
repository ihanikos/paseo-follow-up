# Linked items

The verified things a workspace's work is about: Linear issues, Slack threads, Claude artifacts, docs, GitHub issues
and, when someone links one on purpose, any other URL. PRs are not linked items, because they have their own card.

## Files

- `shared/linked.ts` is pure, with no I/O. It holds the schema, identity (`classifyLink`), dedupe across origins
  (`upsertItem`), exclusions, the cap, the Linear candidate queue (`noteCandidate`, `setTeams`, `dueChecks`,
  `applyCheck`, `takeBudget`) and the one-time migration from Summary links (`migrateAboutLinks`).
- `server/linked.ts` has `LinkedStore` (`linked.json`, written atomically, read on use and never cached in the worker),
  `LinkedService` (drain and migrate) and `liveLinkedSources`, which runs Linear's `get_issue` and `list_teams`
  through the source directory, like the Summary.
- `shared/linked-extract.ts` is pure too. It extracts references from text Follow-up already reads (`timelineRefs`,
  `workspaceRefs`).
- `shared/linked-display.ts` is pure: what the chip, the sheet and Home's search show. `client/linked.tsx` draws it, and
  `client/brand-icons.ts` holds the marks.
- `index.server.ts` runs a loop every 10 minutes, the first 90 s after start: migrate once, note the workspace
  record's references, then drain.

## How items get in

- **`link_item` / `unlink_item`** (an agent, origin `registered`) and **`set_linked_items`** / `follow.set-linked-items`
  (the developer or an agent for them, origin `manual`).
  - A Linear key is confirmed with Linear on the spot. An unknown key or a non-team prefix is refused, not stored.
  - A link is read on the Linear server that lists its organization or is signed in to it ([morning-brief.md](morning-brief.md), *Signed in to*), and that server's "not found" refuses it. When no
    server here is known to have the organization, the first server's answer counts only if it is that organization's
    issue. Anything else says nothing about the link: it is kept as given, without a title, and the reply says it
    couldn't be checked. An agent's such link is refused while the developer's key alone is linked. The same check runs when the item already here has that key and no link of its own; Linear's
    words on that one go when a link is put on it (`linkOver`), as nothing says they are the link's issue's. It never takes the place of an issue already linked with that key: the add is refused, and the
    developer can remove that one and add the link in the Linked sheet. An agent's link never replaces another
    organization's issue the developer linked either, by a link or by its key alone, linked or still waiting for Linear,
    and the reply says so (`staysOver`).
  - When Linear can't be read, the link or key waits (`asked`), with who gave it and why. The reply says it is tried for
    about a day and a half (at once, then after 1, 6 and 24 h), where what already waits with its key may go first, up to as long for each,
    and must be linked again if it doesn't show by then.
  - A PR is refused and pointed to `register_pr`.
- **Given on purpose** has one way in (`LinkedService.attempt`), at once or after it waited, so Linear being down makes no
  difference to what is linked in the end:
  - What waits with a key is tried in the order it was given, before anything new with that key. The later one stands,
    unless the earlier one is more trusted. A key alone is the issue linked before it.
  - An agent's link is refused, with the reason, while the developer's key or another organization's link waits: until
    Linear answers, nothing says it is the same issue. The developer's never waits for an agent's.
  - Calls and the drain take turns on one workspace's key (`inTurn`), so two calls that overlap end as one after the other.
    A slow read holds up its own key only: a drain passes over a key a call has. A removal made while a link is read is the
    later word.
  - A link no server here can check, once Linear answered, is refused when another issue with its key is linked here or
    waits. One that waits already waits on for what was given before it. No check is spent on it till then. A read that failed says nothing of a link, also
    when no server is known to have its organization: it waits and is tried again.
  - An answer with no link of its own is a given link's issue only from a server known to have its organization
    (`answersLink`; Dispatch and sightings too).
  - What waits with a key is tried again while one of them goes, so nothing Linear could decide is left. A workspace that
    moves or is copied to another host takes what waits along.
  - What is refused changes nothing that is kept, at once or after it waited: only what Linear said is remembered. So a
    removal the developer takes back stands until the issue is linked, and an agent's link is told that it waits.
  - One that waited and is refused in the end goes: the reply it got says to link it again, which then says why.
  - A removal by key takes the shown issue and all that waits with the key, and keeps the key out for every organization
    unless they all agree on one. Undo brings all of it back as it was, also while a link with the key waits that was given before the
    removal, unless the key was linked again since the removal or a newer link with it waits. A removal by a link leaves what waits for another organization's issue.
  - What differs from Linear being up: the developer's key isn't about an agent's link that waited and so never showed;
    a link that fits the issue shown is linked at once, before what waits; and a sighting while a link waits, or before
    one, isn't kept (it is no one's word, and is seen again).
  - `tests/linear-sources.test.ts` runs every two actions in a row, each with Linear up and down.
- **Extraction** (origin `extracted`) rides discovery's own timeline batch (`PaseoGateway.linkRefs`). Only loaded
  agents are read, so a dormant agent is never woken for this.
  - Strong: Linear tool receipts, Slack threads the agent read, URLs in completed tool calls, the developer's own
    messages, and the goal, title, PR titles and branches.
  - Weak: agent prose and other agents' messages. A weak key waits for a second sighting before Linear is asked.
  - Only entries past the cached cursor count, so a re-read overlap is never a second sighting.
  - Follow-up's own messages, bare keys in shell commands, PRs and generic URLs never count.
- **Spec and published artifacts** (origins `spec`, `published`) are derived in the view (`linkedView`) from
  `w.spec` and `w.artifacts`, never copied. The spec is tagged and left out of the counts.

## Rules

- **Precision over recall.** An extracted Linear key is a *candidate* and never renders until Linear confirms it.
  It also needs a team prefix that is a known Linear team (`list_teams`, read at most once a day), so lookalikes like
  STATUS-1025 or REVISION-2026 never show. A link is held to neither that list nor its being read.
- **Not found** is remembered in `rejected`: a key is never checked again. A link that isn't found, or whose key got
  another organization's issue, is remembered under its own organization and key (`acme-b/ENG-42`) and is checked again
  at its first sighting after 24 h (`LINK_RETRY_MS`), when its server may list it, so one link costs at most one answered
  read a day. A link the developer or an agent gives is always read. A key a full list has no
  room for isn't read. A read error is retried after 1 h, 6 h and 24 h, then dropped (a later sighting starts again).
  There is never a "couldn't be read" row. A sighted key that waits is tried at once when a link says whose it is.
- **Budget:** at most 6 checks per drain and 120 a day. There are no checks while the resource governor says the VM is
  short of room. The first server is asked for a key once per drain, also when a key alone and a link it answers for
  both wait on it. An empty queue (the steady state) costs one small file read and no MCP call.
- **Trust order** when one key arrives from several origins: manual > registered > spec/published > extracted. A
  more trusted origin takes the record over; a less trusted one only fills in missing fields. The order also holds
  between two organizations' issues with one key; at the same trust a link beats a key alone, then the later one stands.
  Every case (item × way in) is a table in `tests/linear-sources.test.ts`.
- **Whose Linear issue it is:** two organizations can use one key. A link names its organization, so it is read on a
  Linear server known to have it (`LinkedSources.reads`; the first server's teams and its "not found" say nothing about it),
  and another organization's answer is never used. An item someone gave a link to says so (`byLink`). Without it (a key
  alone, read on the first server, and every item saved before `byLink`) the URL is only that server's answer, so it
  doesn't say whose issue the workspace has, and the item counts for every organization with that key
  (`issueWorkspaces`, invariant 1228). One rule (`canSettle`) says what a link seen in passing may do to the
  item with its key, on every path (a sighting, a check's answer, an update, Undo, a move from another host):
  - an item someone gave a link to is that organization's: only a link given on purpose changes it;
  - without one, a link settles it at once when it is the organization of the item's URL (Linear's own answer);
  - when the item has no URL, or another organization's, Linear confirms the link first and the item stands until then.
    Another organization's issue then takes the place of an item only found (`extracted`), never of one the developer or
    an agent linked;
  - a key alone, or a link an agent only mentions in prose (a weak sighting), says nothing.

  A waiting link that was only seen goes as soon as the item changes and it has nothing left to say. An item linked on purpose is changed
  only by linking it again (the Linked sheet offers Add for the link). A workspace has one item a key: an issue that takes another organization's place starts
  over (its own title, who and why). A spec that is another organization's issue than the item with its key is a row of
  its own, so both show; a row is told apart by its `itemRef`.
- **Exclusions stick.** A removed key stays out against every origin; a removed link keeps out only its own
  organization's issue, and removing by a link never takes another organization's item (`unlink_item` says when one
  stays). The Linked sheet's Remove and Unpin send the row's own link when it has one (`itemRef`), so a derived row
  keeps out only its own issue; an issue that moved to another team goes by the key it was linked by. A key alone, with nothing of it linked, is kept out for every organization. Only the developer adding it
  back clears it, and Undo (`undo`, named by the key or link it was removed by; a key alone: the last removal) restores the removed item as it was, unless another organization's issue has its place now
  (then the removal stands). A removal of its key alone goes with it; another organization's stays.
- **Cap:** 50 items per workspace. The oldest extracted item makes room. Registered and manual items are never
  evicted silently: adding past the cap with nothing extracted to evict is refused.
- **Migration (`about-links-1`):** runs once. Summary links Linear had confirmed (with a title), Slack threads with a
  channel, artifacts and docs carry over. Bare keys become candidates. PRs and generic links are dropped.

## UI

The design is §5 of the Linked items design; the rules below are what the code holds to.

- **The references line** (`ReferencesLine`) sits under the Summary and above the status sentence in the panel, the
  larger view and Home's detail pane. It holds the Spec chip (moved out of the title row, so it never jumps) and the
  Linked chip. Phones show the same line under the Summary, never in the 44px bar: beside Home and settings it
  would push settings off-screen at 390pt. With no spec and nothing linked there is no
  line at all, so the panel looks as it did before (`referencesShown`).
- **The Linked chip** (`linkedChip`): a mark and a count per kind, in the order linear, slack, artifact, doc, issue,
  link; at most 4 kinds on desktop and 3 on phones, then `+N` (the hidden kinds' item total). Counts are the view's
  `counts`: done and cancelled count, the spec, PRs and candidates don't. No status colour and no arrow. The desktop
  tooltip reads "6 Linear issues · 2 Slack threads · 1 artifact"; the accessible label spells out the `+N` too.
- **The sheet** (`LinkedSheet`, a host `Modal` titled "Linked"):
  - One field, "Filter, or paste a link or key". Typing filters. A key or URL not in the list becomes a "+ Add …" row
    (`pasteToAdd`), and Enter adds it through `follow.set-linked-items`. The server's refusal shows inline under the
    field. A PR is refused on the spot, and so is anything new at the 50-item cap (`LINKED_FULL`, the server's copy
    too), so there is never an Add row that can only fail. Desktop focuses the field; phones don't.
  - The spec, when there is one, is its own row above the groups (`linkedSpec`): the chip doesn't count it, so it sits
    under no head. Groups by kind (`linkedGroups`), headed "Linear · 6", each head equal to its rows. Open items
    first, newest first; done and cancelled behind "N done". More than 10 open rows show 8 plus "Show N more".
  - Rows (`linkedRow`): a lead, the title, and who linked it and why. A row opens the item in the browser. `⋯`
    (desktop: on hover or focus; phones: always) shows Copy link and Remove inline, or Edit spec link… on the spec,
    which swaps to the spec sheet. Remove is immediate, with an in-sheet "Removed … · Undo" for 6 s, 8 on phones, held while
    hovered or focused (host toasts can't carry an action).
  - First load shows 3 skeleton rows. A change writes the returned view into the `linkedKey` query and invalidates
    Home's index; saving the spec invalidates `linkedKey` too.
- **The disclosure row** (`LinkedItemsRow`): "Linked items" under the spec row in "Spec, agent and recovery", with
  Open, or Add when nothing is linked.
- **Home search** matches linked keys and titles (search field `linked`), and a match through a link says so on the
  row's second line: "Linked · ACME-2468 Parcel sync drops moss pots". The index comes from `follow.linked-index`,
  fetched only while the search field has text and kept a minute (`useLinkedIndex`), so Home's list poll never reads
  `linked.json`. Numbers match exactly or by prefix, never by a typo (`tokenMatch`), so "ACME-2468" can't find the
  workspace linking ACME-2498; words keep their typo tolerance.
- **Reads:** a surface showing the line reads `follow.linked-items` once when it mounts and keeps it a minute. Nothing
  polls.

## Local artifact and Claude Docs titles

`shared/local-titles.ts` is the shared title index and precedence rule. `server/local-titles.ts` reads completed
Artifact and Claude Docs tool receipts from the timeline batch discovery already has. Artifact names prefer the
publish input's title, then the source HTML's title, then description, then filename. Source reads are asynchronous,
limited to the first 8 KB and harmless when a file has disappeared. A completed Artifact read can contribute an HTML
or explicitly labelled page title without counting as a publish. Unknown-tool timeline projection preserves input
and output, including MCP text blocks. Failed calls, assets, list and quickstart receipts contribute nothing.

A Linear link's title is kept by its organization and key (`titleKey`), so another organization's issue never gets it.
The index includes every tracked workspace's `artifacts`, specs and locally titled linked artifacts/docs. A title
known in one workspace fills an unnamed item in another, including existing items at worker start. The backfill is
idempotent and runs without timeline or network reads. New sightings repeat the same fill operation, so a title
learned later repairs existing links. Explicit linked and spec names are never overwritten. Published artifact
records retain stronger evidence over a later weaker or untitled receipt.

Claude Docs `container.create` names are paired with the corresponding successful result URL; operations without a
returned URL cannot safely name a link. Live create receipts were not available during development; projected
unknown-tool payload retention is confirmed in Paseo's projection source and tests. Fixtures cover create results
as MCP text blocks. Claude Docs URLs under `/doc/`, `/docs/` and their public forms classify as `doc`.

When no local evidence exists, the artifact row says **Claude artifact**, with its publisher or workspace mention
and calendar date beneath it. The spec uses the same Claude artifact fallback. No request goes to claude.ai, and
no model session starts to recover a name. Tests: `tests/local-titles.test.ts`, `tests/spec.test.ts`,
`tests/linked-ui.test.ts` and the `a-linked-item-uses-every-known-local-title` status invariant.

`server/transcript-titles.ts` maintains one local receipt index for artifacts still unnamed after the cheap index.
A background tick runs only with untitled artifacts, is gated by the resource governor, and reads in 1 MB chunks, yielding between chunks. The usual cap is 2 MB; while unnamed artifacts and unread
bytes remain, the initial backlog uses at most 4 MB per 30-second tick. An ordered live-shaped replay still put
p90 beyond two hours at 2 MB, so the backlog boost is bounded and verified by the scale check. Scope is every Claude agent Paseo lists in a tracked workspace, including
historical sessions. Paseo's agents are listed (`server/agent-records.ts`) once per scope change or five minutes; only the resulting session
files are opened. Transcripts from workspaces with unnamed links go first, newest mtime first, then the
remaining tracked transcripts, newest first. Every file still reads front to back. No timeline read or agent wake is possible through this service.

`title-index.json` stores one cursor per transcript (inode, size, mtime, byte offset, a bounded partial line and at
most 64 pending Artifact inputs) and URL/title evidence with its source path. Each byte is indexed once, and later
passes read only appends. Replaced, truncated or edited-in-place files restart. A completed file is a persistent
negative result until it changes, so a missing title never causes another per-URL scan. All publish receipts met
along the way contribute their best title using the same resolver; an index hit fills any tracked workspace's link.
When every artifact is named, no transcript discovery, stat or read occurs. If untitled artifacts remain but all
in-scope files are caught up, the index parks with no filesystem work. A changed unnamed-link set, a changed
tracked scope, or the 30-minute recheck wakes it; that slow recheck lists the agents again and checks appends.
Five-minute rediscovery is used only during active backfill. Transcript lines are prefiltered for the bytes
`rtifact` before UTF-8 decoding and JSON parsing. Oversized individual
lines are skipped rather than retained without bound. Raw transcript prose is never persisted in this index.

Run `scripts/screenshots.mjs --only local-titles --scheme dark` and the light variant for linked rows and the spec chip.
`node scripts/scale-check.mjs --realistic --workspaces 140 --awake 5 --title-index --rss-budget realistic` seeds
synthetic transcript appends and verifies two boosted ticks, realistic peak RSS, and reply latency below 300 ms.
