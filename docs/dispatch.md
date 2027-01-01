# Dispatch: start work from an issue, a PR, a link or a sentence

Dispatch (called New before 2.4; internal name and ids: dispatch) starts a workspace and an agent from a source, with an action. The source is a Linear
issue, a GitHub issue or PR link, another link, or the developer's own words. The action says what the agent is asked
to do. Phase 1 shipped in three PRs: the core and the agent tools, the dialog and its entry points, and Settings → Dispatch.

## Files

| File | What it holds |
| --- | --- |
| `shared/dispatch.ts` | Pure rules: actions as data and the built-ins, `renderAction` (placeholders, the 4 KB `{body}` clip, the developer's note), `parseSource`, titles and branches, `resolveWhere` (which project, and why), the record and `dispatch.json` schemas, and the RPC input schemas. Safe on the phone (no Node APIs). |
| `shared/linear-issues.ts` | One typed Linear issue record (`LinearIssue`) and the parsers for `list_issues` and `get_issue` replies, a cut-off reply included (`salvageArray`). Linear's newer MCP server is turned into these replies first (`server/linear-agent.ts`). The Morning brief reuses it. |
| `server/linear-issues.ts` | `LinearIssues`: the reader, through the source directory like the Summary (mcpproxy, or the developer's own Claude Code servers: [morning-brief.md](morning-brief.md#sources)). `list` walks every page up to its limit and is shared for `LIST_TTL_MS` (60 s); `get` reads one issue with its description; `search` runs only on an explicit press. A missing mcpproxy or Linear server reads as `missing`, not as an error. |
| `shared/new-view.ts` | The dialog as pure data: the left list (`newRows`: My issues, a pasted source, "Start from your words" or "Start from your image", "Search all of Linear"), what a row sends to the preview, the action bar (`actionBar`: ⌘↵ the first action, ⌥↵ the second, the rest under More with ⌥⇧↵ the third, Open it when the source has a workspace), the toast that follows a dispatch (`dispatchToast`), Home's row (`homeRecords`, `recordLine`) and the keys (`newKey`). |
| `client/dispatch-toast.ts` | The toast that follows a dispatch once Dispatch has closed (`followDispatch`): Starting, Started with Open workspace and Undo, or the failure with its remedy. |
| `client/new.tsx` | The dialog (`NewDialog`), its host on Home (`NewHost`: a dialog over everything on desktop web, a full screen on a phone), `openNew`, and Home's dispatch rows with Undo (`DispatchRows`). The Project chip, the candidate chips and the picker rows wear Paseo's icon for the project (`ProjectLead`, invariant 480), else the folder. |
| `client/action-row.tsx` | The action row (`ActionRow`): ⌘↵ the first action, ⌥↵ the second, More (⌥⇧↵ its first), or Open it. It starts nothing itself (the caller's `onAction`), so any surface can mount it (the Morning brief's queue). |
| `client/new-entry.tsx` | The sidebar's Dispatch row (`addSidebarHeaderItem`, id `new`), registered only while its Display switch is on (`contributeNewRow`), and that switch's one hook for Settings and setup (`useNewRowSetting`). |
| `shared/new-name.ts` | What the developer sees Dispatch called (`NEW_NAME`, `NEW_OF`, `NEW_WORK`) and the row switch's copy (`NEW_ROW`). See [The name](#the-name). |
| `shared/new-settings.ts` | Settings → Dispatch as pure data: each action row (its ⌘↵/⌥↵/⌥⇧↵ key, PRs only, Edited, Added by an agent, Reset and Delete), the learned teams offered as rules, the category's line. |
| `client/new-settings.tsx` | Settings → Dispatch (`NewWorkCategory`): Actions, Where work goes, Bases. |
| `shared/workspace-name.ts` | How a workspace Follow-up opens for the developer's work is named (`workspaceName`, `paseoNamesFrom`; invariant 458). |
| `shared/dispatch-host.ts` | Several hosts (invariant 505): the Host row's choices and their states (`dispatchHostOptions`), the default (`defaultDispatchHost`), the Project choices across hosts (`projectChoices`), what a host change keeps (`carryOverrides`), and how the agent tools' `host` lands (`resolveDispatchHost`). |
| `server/dispatch.ts` | `DispatchStore` (`dispatch.json`) and `DispatchService`: sources, preview, dispatch, the background create, retries, cancel, Undo, and the action and settings edits. Every outside effect is an injected dependency, so tests run it on a fake Paseo. |

## Actions

An action is data: a name, an icon, a description, instructions with placeholders, an agent (or Dispatch's default), a
workspace kind (`worktree` or `local`; a project that isn't a Git repository always gets `local` unless a worktree is
asked for, which is refused with the reason), a branch rule and what Follow-up does after the start. The placeholders are
`{title} {url} {key} {body} {words} {kind} {team} {repo} {base} {branch}`; an unknown one is refused when the action is
saved, by name. The built-ins are short and plain: they name the source (key, title, url), add one line telling the
agent to read all of it itself (comments, attachments, linked docs and threads), say what to do in a sentence or two,
and keep only what Follow-up's flow needs (branch, base and repo, registering the PR, the spec, the one question). They
never paste an issue's description, since the agent has the same tools. `{words}` is the developer's typed task, empty
for an issue, PR or link. `{body}` is the source's text (an issue's description, clipped to 4 KB): put it in your own
action, through Settings → Dispatch or `set_dispatch_actions`, for an agent without a tracker tool. Dispatch reads an issue's
description (one `get_issue`) only while some action uses `{body}`. A saved built-in still holding the text an earlier
version shipped (which pasted `{body}`) reads as the current built-in; an edited one keeps the developer's text. A line
whose every placeholder is empty is dropped, so typed text without a key or URL still reads as a sentence and gets no
"Read {key} yourself" line. The developer's note goes after the instructions as "Note from the developer: …".

Built-ins, in order: Create PR, Plan as artifact, Investigate, Just open (hidden by default; the project folder), and
Check out PR (offered only for a GitHub PR link: a GitLab merge request link is a plain link until Paseo checks out
GitLab merge requests), then Do the work (hidden by default; the Assistant's handoff of a job that needs no PR,
`start_workspace` with `pr: false`, invariant 1137), and Send as is. A built-in can be edited, hidden, moved or reset, never deleted. The saved
list is `null` until the developer changes something, so new built-ins reach everyone.

**Send as is** (`as-is`): the agent's first message is what is in the box, character for character (`{input}`, which only
this action has and which can't be edited), then the note's words after an empty line; no lead, title, link or line about
other issues. Spaces and empty lines around it go, as Paseo drops them from any message. Its place, and whether it shows,
is a field of its own in `dispatch.json` and in the settings sync (`asIs`; `savedActions` and `effectiveActions` take the
list apart and put it together): a Follow-up from before it can't read a list that holds it. For words typed in Dispatch it is the first button and Create PR the second, unless the developer put the
actions in an order of their own (`actionsForDeveloper`; hiding, editing or adding one is no order; only the shown ones count). For an issue, a link
or a PR it stands behind the others, and with only images on the field it isn't offered. An agent that starts words
without naming an action still gets Create PR. The preview says "The agent gets exactly what you wrote." in place of Show
instructions.

`a-prompt-says-each-thing-once` (invariant 117): the first message never carries the same text twice. A text value
another placeholder holds in full is said once, in the fuller one; a line left naming nothing says "the task below"; a
link or sentence is written once and then reads "it". Branch names end on a word.

## Where work goes

`resolveWhere` decides the project, in this order, and always says why:

1. The developer's pick.
2. The link's repository (a GitHub issue or PR, or any github.com link): the project whose checkout's `origin` is that
   repository. A project's repository is Paseo's remote key, else the checkout's own `origin` (`gitProjectRepo`), since
   Paseo keeps the key it derived when the project was added.
3. The project of the source's live workspace ("Where its workspace is"): an issue already being worked on is never
   ambiguous, so its preview offers Open it with starting another in the same project.
   A source that names a repository no project has stops here and asks ("No Paseo project has owner/name as its
   origin…"): pick a project or clone it first. It never falls to a rule, the last used or the only project
   (`a-source-names-its-own-repo-and-holder`, invariant 158).
4. The team's rule (Linear team key → project). A rule naming a project that is gone asks again and says so.
   Two Linear organizations can both have a team with that key, and a rule doesn't say whose it is. Once links show both
   (the queue, linked items, earlier dispatches; `teamOrgs`), the rule is for an organization that has work in its
   project: a dispatch of its issue there (its record counts after the workspace is archived), or a workspace whose first
   linked issue is that organization's by a given link. When its history (step 5) points to another project and another
   organization has as much work in the rule's, Dispatch asks and says both. Another organization's issue goes on to step 5 with
   its own organization's work only, and when nobody's work is there, Dispatch asks. It says the pick isn't saved: the
   rule stays as it is. With one organization nothing changes.
5. Learned: at least `LEARN_MIN` (2) of the team's workspaces, `LEARN_SHARE` (70 %) of them in one project. A workspace
   is the team's when it links one of its issues or its own record names one (goal, title, a PR's title or branch;
   `learnedTeams`), so it counts from the start, not once the linked loop has confirmed the key with Linear.
6. Your words (`the-words-name-the-project`, #634): a plain-text task that names a project gets it. A project's
   names are its name, its folder's basename, its repository's name and `owner/repo` (`projectAliases`, at least
   `ALIAS_MIN` characters). A generic single word never counts: one under `WORD_ALIAS_MIN` (4) characters or in
   `GENERIC_ALIASES` (app, web, api, server, client, core, docs, site, ui, backend, frontend, mobile, infra, tools,
   utils, common, shared, main), so "the app crashes" leaves the guess alone; such a project is still named by its
   `owner/repo`, and hyphenated and multi-word names always count. `projectsNamed` matches each whole, in any case, never inside a longer word, a hyphenated
   word or a path, and counts each project once however many of its names appear. One project named, with the no-team
   rule on the last used project: it is the guess, drawn dashed with "From your words: <the name that matched>".
   Several named: Dispatch asks, those projects first and tagged "in your words", every other project still pickable.
   With the rule on `ask`, it asks with the named projects first. The guess reads only the words, so it changes only
   when they do (the steady preview, below), and Start sends the guessed project the preview showed. A pick always wins.
7. For a source with no team (a link or words) that names no project, the last used project, drawn as a guess, unless
   the no-team rule is `ask`.
8. The only project that can take a worktree.
9. Otherwise ambiguous: Dispatch asks, and a pick for a team with no rule is saved as that team's rule (asked once per team).

The base is the project's saved base, else the repository's default branch (`origin/HEAD`, read once an hour), else
`main`. The branch is the issue's own Linear branch name or one from the title; Paseo picks a free name if it's taken.

## A dispatch

`follow.dispatch` checks the preview's blockers, writes a `queued` record and replies. The create runs after the reply,
so the dialog never waits on Paseo. Dispatch closes on that reply (`dispatch-is-quick`, invariant 265) and a toast
follows the record:

- **creating**: `workspaces.create` with a branch-off worktree, a PR checkout (`action: "checkout"`, `githubPrNumber`
  and `checkoutSource`, as Send to Paseo does), or the project folder for Just open.
- **starting**: the agent, with the rendered instructions as its first message.
- **created**: Undo is offered for `UNDO_WINDOW_MS` (10 minutes) and archives the workspace. A start of the Assistant's
  has an hour (`ASSISTANT_UNDO_MS`, `undoMs` on the record), and its Undo loses nothing (`stopAndCheck`, `server/started-undo.ts`): it stops the agent, then keeps
  the workspace when git shows work that isn't committed or pushed, when it holds a file git ignores that the project's own checkout doesn't have
  with the same content (packages, build output, caches and links don't count), when another agent or a terminal is in it, or when any of that can't be
  read, and the record says which (`leftBehind`). The source is linked to it.
- **failed**: Paseo refused the workspace (nothing was created), or the agent couldn't start, in which case the
  workspace just created is archived again (`a-failed-dispatch-leaves-nothing-behind`). The record says what was left.
- **queued** again while Paseo can't be reached, or didn't answer, retried after 15 s, 1 min, then every 5 min. Undo on
  a queued dispatch cancels it, unless Paseo was already asked and hasn't answered: then it may be there, and Undo comes
  once it answers. Undo in the moment a try is just ending, or hasn't said yet whether it starts anything, waits for it
  (5 seconds at most) and reads the record again; a start that really began is never cancelled. A list of projects, a model or a mode that couldn't be read because Paseo was away waits too, with the
  workspace it already has: only a list that was read can say the project is gone.

Each create goes out under one key, with the workspace's and the agent's id picked before Paseo is asked, both kept on
the record (`made`, never sent to the app). Paseo works a key once and answers a second ask with the first one's outcome,
so a start whose answer was lost is asked for again, with the same words, and never made twice
(`a-lost-answer-is-not-a-failure`). An earlier ask is looked for by its id first. "Nothing was created." is said only
when Paseo refused it and has no such workspace. When Paseo stopped in the middle of making one, its receipt can keep that
answer for good: if Paseo then says there is none, the start asks anew under another key and ids, five times at most.

The workspace's name (invariant 458, `shared/workspace-name.ts`): a dispatch from the developer's words passes those
words as `firstAgentContext` and no title, so Paseo names it with AI exactly as its own New workspace button does (the
first line of the words until the name arrives). The record keeps the words in `nameFrom` until then. A title the
developer typed in the dialog, and the title of an issue, PR or link (its key first), are kept as they are: Follow-up
finds an issue's workspace by the key in its title, and the issue's title is already its name. The Assistant's
start_workspace follows the same rule when it starts work without New's dispatch.

A worker that restarts while a dispatch is creating or starting asks for it again under the same key. A record from before
starts had a key is marked failed and says to check Paseo's sidebar.

## Rules

- `dispatch-needs-a-click-or-a-confirmed-plan`: nothing is created except from the developer's click or an agent's
  confirmed plan. The agent tool `dispatch` dry-runs first (the same preview the dialog shows). Its plan freezes the
  resolved project and the instructions' hash, and confirm is refused if what it would send has changed.
- `the-overseer-starts-what-the-developer-asked` (invariant 105): the Assistant's dispatch passes its start gate, which
  hands the source's key to `gate(actor, key)`: a Linear key, or a GitHub issue's or PR's `owner/repo#N` (invariant 417).
  It passes on the developer's own words, quoted in `asked` ([a true quote starts it](ai-roles.md#a-true-quote-starts-it)), or on their press on a card. The quote is the note, never the Assistant's summary
  of the issue. `start_workspace` takes `linear_keys`: the first is the source, the others (`also` on the input and the
  record) are named to the new agent and linked to the workspace. `task` beside keys is the
  Assistant's brief, at most 2,000 characters, headed as its words and quoted (`briefLines`); the dry run's `existing`
  lists the issues a live workspace already has. To another host both go in the note, which an older copy understands.
- `a-failed-dispatch-leaves-nothing-behind`: see above.
- `new-reads-nothing-while-closed`: Linear is read only when Dispatch asks; the one timer is a queued dispatch's retry.
  Settings → Dispatch reads Dispatch's own settings once when the tab opens, never Linear.
- `an-action-is-data` and `new-never-switches-the-project-silently`: see AGENTS.md's invariants.
- The Assistant's own dispatches keep its new-workspace gate: their quoted words or their press
  (`gate`'s `work` says what it is about: the same work starts once), also when another host starts it (`Overseer.dispatchElsewhere`). Its `start_workspace` is an alias of `dispatch` with Create PR for one release.
- `any-agent-starts-a-workspace`: any followed main agent's `start_workspace` is the same dispatch in one call
  ([below](#an-agent-starts-a-workspace)).

## An agent starts a workspace

A developer tells the agent they're talking to: "spin up a separate workspace for this". Every followed main agent lists
`start_workspace` for that (`server/start-workspace.ts`), one call on top of the dispatch above. `task` is the
developer's words; `brief`, `title`, `project`, `host`, `model` (an id, or `provider/model`) and `thinking` are optional.

- **When it runs at once.** `startAsk` (`shared/overseer.ts`) reads the developer's last three messages in that chat
  (`developerTurns`: only theirs, by sender and by Follow-up's own record of what it sent). It is stricter than the
  Assistant's check (invariant 105), because a wrong start costs a workspace and an agent and a dry run costs one call.
  Only a plain request runs it: a start verb whose object is the workspace ("open a new workspace for the flaky test"),
  or work sent to a separate, dedicated or top-level workspace or its own ("look into the export in a separate
  workspace"), or a yes when the agent's last question offered one. "In a new workspace" after other work, a "workspace
  button" and "but not yet" don't. Anything else is a dry run with a plan id, as `dispatch` is. The sentences are rows
  in `tests/start-approval-corpus.test.ts`. An older message that already started a workspace asks for nothing more.
- **The words arrive as they were said.** `task` goes as it is when it's in the developer's messages. When it isn't,
  the developer's messages go whole and the agent's text goes below them as background, labelled as not the
  developer's. `brief` is always background. A single Linear key in the words makes the issue the source and the words
  its note.
- **Defaults.** The caller's project (a worktree when it's a repository), or no project when the caller has none or `project` is `"no-project"` (a blank or `"none"` follows the developer's words: agents also send it for "nothing to say"); New's agent,
  model and mode. A mode stricter than the caller's is lifted to the caller's (`liftedMode`).
- **What it makes.** A top-level workspace with no parent in Paseo, followed at once, with its goal set from the
  developer's words and a main agent of its own that reports to the developer.
- **The answer** waits up to 45 s (`START_WAIT_MS`) for the workspace and gives its id, title and link. The caller's chat
  draws it as a card with Open ([client.md](client.md#created-agent-and-workspace-cards)). The same words again within an hour return the first
  one. A workspace that already has the issue is named, with its link, before a second one is made. On another host it is queued, as `dispatch` is.
- **Finding it.** One line in the main agent's text. An agent that uses Paseo's own create tools for such a request is
  told once in that turn ([hooks.md](hooks.md)); nothing is blocked.
- `scripts/check-start-workspace.mjs` measures it with real agents ([testing.md](testing.md)).

## The dialog

Every entry point goes through one path, `openNew` (`client/new.tsx`): Home's **+ Dispatch** (first in Home's header), the
sidebar's **Dispatch** row, ⌘K **Follow-up: Dispatch…** (its title names the key) and **Start work from anywhere**, the Display setting
`new_shortcut` (⌘⇧N, ⌘⇧O or None). Unset, the key is ⌘⇧N in Paseo's desktop app and ⌘⇧O in a browser tab, because
Chrome keeps Ctrl/Cmd+Shift+N for a new incognito window and never hands it to a page (`newShortcutPreset`,
`shared/search-key.ts`); a pick wins everywhere. The key shares Search from anywhere's one capture listener
(`client/search-key.ts`), and pressing it again closes Dispatch. On Paseo 0.20+ it is a Paseo action instead, "Follow-up: New…" in Settings → Shortcuts, where the developer changes the key; the pick above is its default (`client/anywhere-actions.ts`, AGENTS.md invariant 33). The Home on screen shows the dialog in place; with none on
screen (a chat in front, or only a Home Paseo keeps mounted behind) the request waits and Home opens with
`?new=<nonce>`, whose host shows it (`enterNew`, `index.client.tsx`). Which Home shows it is the host slot's rule
(`client/host-slot.tsx`, invariant 96 `new-opens-where-you-are`): the one showing it keeps it, else the newest host on
screen, never a hidden one; Report an issue and Rename title with AI use the same slot. The `new` token acts once per page (invariant 452,
`client/one-shot.ts`): Paseo mounting Home again with the same route (its host picker, a host reconnecting, a plugin
reload) never opens Dispatch again, and a request no screen shows within `NEVER_SHOWN_MS` (15 s) is dropped rather than
opening on a Home mounted later.

- **Quick:** picking an action closes Dispatch at once, and the next Dispatch opens empty: once an action is
  accepted the task field forgets its words (`a-clear-before-close-is-kept`). Closing without starting anything keeps
  them for next time. One toast follows the dispatch, updated in place
  (`followDispatch`, `client/dispatch-toast.ts`): "Starting <short title>…" (the source's key, else its title cut at a word
  within 40 characters), then "Started" with **Open workspace** and **Undo** for its window, or "<short title> didn't start:
  <why>" with the failure's remedy. There is no result screen and no Start another; reopening Dispatch is the same.
  The toast reads the one record a second while it starts and stops once it settles; a dispatch queued because Paseo
  can't be reached says so and hands over to Home's row, as does one still starting after three minutes.
- **Desktop:** the sources on the left (the field, focused, then My issues: only issues you could start, the first
  preselected; each row says where it would go, or a muted "→ which project?" when Dispatch would ask), everything about the selected
  source on the right (Project, From, Workspace, Branch, Title, Agent, Show instructions, a note), and the action bar
  across the bottom. ⌘↵ (Ctrl+↵ off a Mac) runs the first, green action from anywhere in the sheet, the note
  included (Open it on a source with a workspace); ⌥↵ the second and ⌥⇧↵ the third (More's first), likewise. Plain ↵
  also runs the first, but only when no other control has focus: in the note or an edit field it types, and on a focused
  button (the second action, More, a row, a chip) it runs that button, native activation first (`keyTarget`); ⇧↵ starts a new line, ↑↓ move the list (the caret once the task
  has more than one line), ↵ on "Search all of Linear" searches, ⌘I shows the instructions, Esc closes. Each button,
  and More's list, shows its chord. A fourth action has none: Paseo binds every Cmd/Ctrl/Alt digit chord at window
  capture, before Dispatch sees it, so the map stays on Enter.
- **Phone:** the list with the bar pinned at the bottom, then a preview screen for any other row; on both, the bar's
  line names the target, its base, the agent and its mode before the click. While the project is unknown the list
  screen's bar asks instead ("Which project for ACME?" and the same chips as the preview's card), so the disabled
  actions are never without a way to pick one; the line shows the key and "which project?" only.
- **Disabled actions:** while the project is unknown or a blocker holds, the primary wears the disabled-primary tint,
  the outlined buttons go flat with muted labels, and no button shows its key.
- **Which project:** the project choices commit at once (up to four, then Other… for the full list); the fields below
  fill in once one is picked. The amber card is the one place the question is asked in the warning tone.
- **A source with a live workspace:** Open it (↵) leads, and starting another stays under the usual gate.
- **Issues that already have a workspace** (`a-taken-issue-is-not-a-suggestion`, invariant 95) are never suggested:
  My issues folds them into one quiet last row, "N issues already have a workspace", that opens in place; each is muted and
  names its workspace, and ↵ opens it. Preselection and ↑/↓ reach them only once the fold is open, and a list with
  nothing else says "Nothing new to start." above the fold. Pasting one's link still shows it first, with
  Open it as ↵. One predicate decides it, `issueWorkspaces` (`shared/issue-workspace.ts`): a live workspace that links
  the issue, or one tracking a PR whose branch or title names its key as a whole token (`acme-12-…`, "ACME-12 …";
  ACME-12 never matches ACME-123). Every linked key counts, so a pasted GitHub issue (`owner/name#12`) or link is held
  by the workspace that linked it, and a GitHub issue by one tracking a PR on Dispatch's `issue-12-…` branch in its
  repository; `sourceHolder` reads it for every source kind, after a PR's own tracking workspace. Several: the PR's workspace over one that only links it, then the most recently
  active. Two Linear organizations' issues with one key are two issues: a workspace whose link names the organization has
  only that one's, and one known by the key alone has it for each (`holderOf`, invariant 1228). Compass's suggestion about the other one is a row of its own, also when the listed one is taken. A row in My issues sends its issue's link. A link at a tracker's own address (`issueLink`) is that issue when a Linear server here lists its organization or is signed in to it, and its workspace links that issue with its link, so it is never the first server's issue with the key (`classifyHere`: Add, `link_item` and `unlink_item` with that link then mean that issue too); any other page stays a link. `routes` and `taken` are of the listed issues, which are one server's, so a key there is one issue; Compass's are none of them. A workspace that holds that link as a web link has the issue too, however the link is written. Try again on a start of several issues puts their keys in the field, then the first one's link, which says whose it is (`retryOf`). A pasted link reads "Not found in Linear" only when a server known to have its organization says so. The worker builds it once per read from state it holds (`issueHolders`, `takenIssues` in `index.server.ts`)
  for Dispatch's list (`taken` in `follow.dispatch-sources` and `dispatch_sources`, with each one's `routes[key].existing`),
  dispatch's `existing` (paste, preview and the `dispatch` dry run) and the Morning brief's queue.
- **Failures:** the toast's button is the remedy: Change agent when the agent didn't start (the workspace was archived
  again), Change base when a new worktree couldn't be made; Try again otherwise. Each reopens Dispatch on that source,
  the remedy's field open. Home's row for a failure (kept for the hour) says why first and offers Try again (Dispatch,
  on that source).
- **Agent:** the chip picks the provider, model and mode for this dispatch only (`agent` on the input, kept on the
  record so a retry starts the same agent). An agent passes the same `agent` to `dispatch`, and the Assistant passes
  `provider`, `model` and `thinking` to `start_workspace`. The preview checks every pick against Paseo's provider
  catalog with one function (`resolveAgentPick`, `shared/agent-settings.ts`, invariant 369): ids or labels in any
  spelling come back as ids (those are what the record keeps), and a pick that can't run here is a blocker naming what
  can. A partial pick is laid over the agent the action would start anyway, so it keeps the configured rest (thinking
  alone keeps the provider and model; a model of the same provider keeps the mode and thinking); only a change of
  provider starts from the pick alone. With no catalog the pick goes through as given.
- **Home's row:** dispatches in progress, failed in the last hour, or still undoable come on the home feed
  (`dispatches`), so Home reads nothing of its own; on a Paseo without feeds (0.15) Home reads them once on start,
  once each time Dispatch closes and once when a dispatch the toast follows settles (`onDispatchSettled`), never on a
  timer. One that finishes while Dispatch is closed says so in a toast with
  Undo, unless the toast that followed it from Dispatch already did (an agent's or the Assistant's dispatch).

`new-reads-nothing-while-closed`: closed, Dispatch makes no request (no feed, no timer) beyond the toast following a
dispatch just picked, one record a second while it starts. Open, it reads the list once and a preview per selection.

The task field is the dialog's main element (`TaskField`): multi-line, growing with the words (96 to 176 px on
desktop, 88 to 160 on a phone, then it scrolls). On desktop it sits across the top, centred and at most 760 px wide,
above the list (360 px) and the preview; on a phone it tops the list screen. Enter still starts the selected action on
desktop and ⇧↵ adds a line (the hint under the field says so while it has words); once the task has more than one
line, ↑↓ move the caret, not the list. Pasted text keeps its lines.

The preview belongs to the selected row, not to its text (`steadyPlan`, `samePlan` in `client/new.tsx`): while the
words change, the row keeps its last preview on screen until the next one arrives (asked 150 ms after the last
keystroke), an answer that says the same thing changes nothing on screen, and a picked project, agent or note stays.
Only picking another row clears it. 2026-11-25: every keystroke blanked the right side to "Reading the source" and
reset the overrides. Guarded by `tests/new-dialog.test.ts`.

## Settings

Settings → Dispatch has four sections. It reads `follow.dispatch-actions` and `follow.dispatch-settings` when the tab
opens and never polls; every change goes through `follow.set-dispatch-actions` and `follow.set-dispatch-settings`, the
RPCs the agent tools `set_dispatch_actions` and `set_dispatch_settings` run.

- **What it offers, in this order**: every action in Dispatch's order, with its key (⌘↵, ⌥↵ and ⌥⇧↵ for the first three shown for an issue, Ctrl and Alt off a Mac), "PRs
  only", "Edited" or "Added". Each row drags to its place and shows or hides; open, it has Move up, Move down, and Reset to
  built-in for an edited built-in or Delete (asked twice) for an added one. Reset all to built-in restores the shipped list.
- **Where work goes**: the no-team rule ("The project I used last" or "Ask which project"), each team's rule (change
  it or remove it), A Linear team (adds a rule: a team key and a project), and each team whose history points at one project without a
  rule, offered as "Make it a rule".
- **New branches start from**: a base branch per project that can take a worktree, each project with one of its own on a row, Another
  project to add one; the rest start from the repository's default branch.
- **Its sidebar row** switches in Settings → Display → Sidebar, where the last line points; there, while it's on,
  the section's info tip says how to hide Paseo's own New workspace row ([below](#paseos-new-workspace)). Agents: `set_display`.

The agent Dispatch starts for an action without its own is **Settings → Agents → Dispatch** (role `dispatch`). Its default
is "Same as the Assistant": the Assistant's provider, model, mode and effort. A pick of its own is a normal row (provider,
model, effort, permissions). The Dispatch-from-anywhere key is in Settings → General → Keys ([settings.md](settings.md)).

### The sidebar row is optional

`new-row-is-optional` (invariant 114): the sidebar's Dispatch row follows `enable_new_sidebar_row`, live on every device
(the Display feed, as for Follow-up's own row), and an unreadable value keeps it on. Off removes only that row: Home's
**+ Dispatch**, ⌘K's **Follow-up: Dispatch…** and Dispatch's key never read the switch. Guarded by `tests/new-row.test.ts`.

### Paseo's New workspace

Paseo 0.17.4 keeps which sidebar rows show, its own **New workspace** included, in its per-device app settings
(`sidebarNavItems`, `packages/app/src/sidebar-nav/use-sidebar-nav-items.ts`). The plugin API has no call that reads or
writes them, and `openSettings` opens only a plugin's own settings screens, so Follow-up can't hide that row for the
developer or link to the page. The tip names the place instead: Paseo Settings → Sidebar → Header, switch off New
workspace, on each device. If Paseo adds such a call, the tip becomes a button (the developer's click only).

### The name

The feature was called New until 2.4 and is Dispatch since (decision Q160); its ids were always `dispatch` (and the
Settings id and file names keep `new`). Every user-facing string that names it builds from `shared/new-name.ts`
(`NEW_NAME`), so a rename is a change there: the dialog, the sidebar row (and its title in Paseo's Settings → Sidebar),
⌘K, Home's button, Settings → Dispatch, Agents → Dispatch and the messages that name it. ⌘K still finds it by "new"
(`OLD_NAMES`). `tests/new-row.test.ts` fails on a literal name for this feature in `client/`, `shared/`, the entry or
the dispatch server. Agent tool descriptions and these docs name it in words and follow a rename by hand.

## Several hosts

With Follow-up on two hosts or more (dispatch-starts-on-the-chosen-host, invariant 505) the preview starts with a
**Host** row, above Project: one chip per host Paseo lists, the chosen one ringed and checked. A host that can't take
work is a muted dashed chip with its reason ("laptop is offline", "build-box has no Follow-up") and never the default.
With one host nothing is drawn.

- **The default**, in order: the host the request asked for (a failed dispatch's Change agent or Change base reopens
  on its host); the host the developer started work on last (the newest record any host's `dispatch.json` holds, so it
  follows them to every device); the host with most of their tracked workspaces, when one clearly has most; this host.
  The line beside the chips says which ("Where you started work last").
- **What follows the host:** every read and the dispatch go through the chosen host's own copy (`follow.dispatch-preview`,
  `follow.dispatch`, `follow.dispatch-settings`, `follow.agent-settings`), so the project's base, the agent choices
  and the branches are that host's, and the record, the toast, its Undo and Open workspace live with the workspace.
  My issues stay one list, read on the Assistant's host (it runs the Linear queue).
- **Projects:** Other… lists the chosen host's projects, then any only another host has, tagged "on laptop"; picking
  one moves the Host chip with it and says so ("acme/api is only on laptop"). A repository on both hosts shows once.
- **Changing host** keeps the developer's words (title, branch, workspace kind, note, pasted images) and the project
  when the new host has one of the same name; the old host's base and agent pick go.
- The phone's dock line names the host after the project ("ACME-142 · acme/app on dev-box from main · Claude").

Agents: `dispatch` and `start_workspace` take `host` (a label or id); the dry run lists `hosts` and the default (this
host). A worker can't reach another host, so another host's dispatch is planned without a preview (that host's own
Dispatch picks the rest; `projectId` may be a project's name there) and, once confirmed, queued in `fleet.json`'s
outbox. The app's courier (`runCourier`, invariant 478) starts it through that host's own `follow.dispatch` the next
time the app is open with both online, acking it at once. The item's own id goes along (`handed`) to a host whose facts say
it takes one (`startsOnce`), and that host records the start under it: when the ack gets lost, or two devices hand the
item over at the same moment, the first record stands and nothing more starts, whatever Dispatch would refuse by then.
One it refused stays refused (`refused` in `dispatch.json`). While that host's facts can't be read the item waits. An older host takes no id and can still start it twice. This host's own queue rides on `follow.fleet-rows-out`.
Pasted images never queue. An unknown host is refused with the hosts, and nothing starts.

## Agent tools

`dispatch` (planned), `dispatch_sources`, `dispatch_records`, `dispatch_undo` (planned), `dispatch_actions`,
`set_dispatch_actions` (planned), `dispatch_settings` and `set_dispatch_settings` (planned). See
[rpcs-and-tools.md](rpcs-and-tools.md).

## Known gaps in phase 1

- Starting in an existing worktree.
- Attachments (images, files) with the source.
