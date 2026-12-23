# Using Follow-up

The [README](../README.md) says what Follow-up is and how to install it. This page is the rest: setup, each part of
the app, settings, updates and a few things for specific setups. Screenshots use synthetic workspaces, people and PRs.

- [Setup](#setup)
- [Using it](#using-it)
- [Updates and What's new](#updates-and-whats-new)
- [Helper agents and providers](#helper-agents-and-providers)
- [Settings](#settings)
- [Report a bug or request a feature](#report-a-bug-or-request-a-feature)
- [Upgrading from 1.x](#upgrading-from-1x)
- [Data and access](#data-and-access)
- [Memory on Linux](#memory-on-linux)
- [Working on Follow-up](#working-on-follow-up)

## Setup

The first time Follow-up loads, setup opens as a popup: a welcome page with what Follow-up adds and how to undo it,
then four short steps and a done page. It takes about two minutes, and **Skip setup** leaves it on any screen with the
defaults. Close (X) puts it away without losing your place: Home shows **Finish setup**, which opens it again.

<img alt="Follow-up's setup popup, welcome page: the Follow-up logo, a one-line pitch, what it adds to your agents, your chats and your pull requests, and a Start button" src="screenshots/follow-up-setup.png">

1. **What Follow-up needs** checks GitHub, GitLab and your agent providers, with the fix to copy for anything missing.
2. **What Follow-up may do on its own** asks only what sends turns to your agents, answers for them or runs without a
   click: sending fixes on their own, asking agents to say what they need, approving prompts for agents in Bypass or
   Full access, what agents do while a question is open, following every workspace, Summaries and updates. Each says
   what it costs.
3. **In your sidebar** is the same card as Settings → Display → Sidebar: a picture of Paseo's sidebar
   and a switch for each of Follow-up's rows (Follow-up, Catch up, Dispatch, Pull requests). On a Paseo with sidebar
   views, it also shows where in Paseo to make Follow-up the whole sidebar.
4. **Send to Paseo** says what it is (each pull request's GitHub page in Chrome shows the workspace and agent that own
   it, with a way back to Paseo) and what it adds (another Paseo plugin and a Chrome extension), then sets it up with
   the same card Settings shows: one click installs the plugin (the `send-to-paseo` package from npm, only after you
   click Install or approve an agent's request), then you add the extension and pair it. Finish without it and
   nothing is installed.

The done page says what is now true, what to try next, and links Dispatch, the Assistant and Sources in Settings.
Every switch is the same one Settings shows, and saves as it changes. Run it again from Settings → General → **Set up
Follow-up again**.

GitHub is optional. Without the GitHub CLI (`gh`), or with it signed out, setup lists GitHub as optional with a link to
install it, or a button to sign in, and everything that isn't about GitHub works: workspaces, Needs you, questions,
briefs, Catch up, the Assistant, tasks and Compass. What GitHub adds (PR status, repairs from review threads and failed
checks, Merge, reviewers, Wait for checks, deploy checks and PR stats) each says in one line what's missing and how to
turn it on, and Follow-up makes no GitHub request meanwhile. Install `gh` on the computer running Paseo whenever you
like, then press **Sign in** in Settings → Pull requests and enter the one-time code on GitHub's page (or run
`gh auth login` there). Follow-up notices within a minute, no restart. The same place says when a login ran out.

GitLab merge requests work through the GitLab CLI (`glab`, 1.132 or later recommended) on the same computer: sign it in
with `glab auth login --hostname <your GitLab host>`, or give the Paseo daemon `GITLAB_TOKEN` and `GITLAB_HOST` in its
environment. A project whose remote is on gitlab.com, on the host in `GITLAB_HOST` or on a host glab is signed in to
gets its merge requests followed like PRs: pipelines, approvals, open discussions, conflicts, repairs, Merge, When
ready (it needs a pipeline running on the latest commit), Add reviewers by username, and Wait for checks. Graphite, merge queues, deploy
checks, PR statistics and reviewer suggestions aren't on GitLab yet, and each says so where its control would be.
Setup doesn't check glab. The [README](../README.md#gitlab-merge-requests) has the details.

## Using it

Open **Follow-up** in Paseo's sidebar for Home, or the Follow-up icon in a workspace's header for that workspace's
panel. ⌘K (Ctrl+K) has a Follow-up command for most things.

Home lists every workspace, grouped by what it needs from you. When an agent finishes, asks something, hits an error
or waits for a permission, it moves to the top, under **Needs you**, and stays there until you mark it done or reply.
You act on it right there, without opening the chat.

Each running workspace's row, and the top of its panel, says what each agent is working on and what it's doing now:
"Capping the retry gap 2 of 4 · working 6m". Agents say what they're working on, with the steps before and after it, when
they sync with Follow-up; until one does, the line shows only what it's doing (working, waiting on your OK, waiting on
CI, idle). It never shows tool calls or files, and it costs no AI.

When a PR's checks fail, it hits a merge conflict or a reviewer leaves comments, Follow-up sends them to the agent
that made the PR, in one message once it's idle. You're only asked for what's yours to decide, like merging. Works
with plain GitHub; Graphite is optional.

Type in Home's search box and an agent that knows all your workspaces passes your question to the one doing the work.
Optionally, Follow-up orders the list by what your Linear issues, Slack mentions and review requests say matters most.

To keep a workspace on top, right-click its row and pick **Mark important**. Its rows then come first in Needs you,
right after anything that's blocked on you, and wear a small star. **Not important** puts it back.

On Paseo 0.16 or newer, Follow-up can also be your sidebar: pick **Follow-up: Needs you** in Settings → Sidebar →
View. Follow-up 2.0 still runs on Paseo 0.15; there it simply doesn't offer the view.

On Paseo 0.17.1 or newer, a finished workspace's row in Paseo's own sidebar carries a green **Finished** badge. Turn it
off with **Follow-up: Finished** in the sidebar's Show menu. Older Paseo versions get a Done label on the row instead.

<img alt="Paseo 0.16's sidebar showing Follow-up's view: workspaces grouped by what they need from you, each with its status, beside the selected workspace's chat" src="screenshots/follow-up-sidebar.png" width="600">

<img alt="A workspace in its own Follow-up tab: 1 of 3 PRs merged, a stack bar, a question to answer, a repair ready to send, the two open PRs and the spec" src="screenshots/follow-up-panel.png">

### Show only one project or host

Workspaces you made without a project are grouped and filtered as **No project**.

To see only one project's work, right-click one of its rows (long-press on a phone) and pick **Show only app**, or
pick it in Display → **Project** (the sliders icon over Home and the sidebar view). **Labels** filters the same way, and
with more than one host **Host** shows only one host's workspaces; filters combine, and each takes several picks.
Home, the sidebar view, Follow-up's sidebar badge, the right pane and Catch up then show only that work, and "Sign off &
next" stays inside it. Everything else keeps running. One line above the list says **Project: app**, how many need
you elsewhere, and **Clear**; tap the count to see everything on that screen until **Filter again**. Filters are saved
on the host, so your phone follows them. Paseo's own sidebar and its notifications aren't Follow-up's and still show
everything.

### One Assistant across hosts

With Follow-up on two hosts or more there is one Assistant, on one host; its header says which ("on dev-box"), and
Settings' host line says what runs there. Only that host writes today's message and runs Compass, AI priority and PR
statistics, so nothing runs twice. The Assistant still sees every host's workspaces, and a message it sends to an agent
on another host goes out the next time the app sees that host (or is dropped after a day). If two hosts each already
had an Assistant, the one with your sources set up stays and the other stops; its history is kept.

### Answer a question

When an agent needs a decision, it asks in a card with lettered options, its recommendation and room for your own
answer. Answer on Home, in the workspace's side panel, in the bar above the agent's message box, or on your phone. The
answer goes straight into the agent's chat.

Pick an option, add a note if you like, and send. Cmd+Enter (Ctrl+Enter) sends. If the agent is busy or waking up,
the card says Sending until it has the answer, and offers Send again if it couldn't deliver.

<img alt="A question card: three lettered options, A recommended, with a note for the agent" src="screenshots/follow-up-questions.png">

Using another plugin that also asks you questions? Both work side by side. When an agent asks you through the other
plugin's tool, Follow-up doesn't nudge it to ask again at the end of that turn, so one decision makes one card. Still,
pick one place for questions so you answer in one place.

### Catch up

**Catch up** on Home goes through everything that needs you one card at a time: answer, merge or sign off, and the
next card comes up. Skip moves a card to the end, Later snoozes it, and More context asks the agent to explain before
you decide, while the deck moves on. On desktop the keys do it all (S lists them); on a phone the moves sit under the
card.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/follow-up-catch-up-phone-dark.png">
  <img alt="Catch up on a phone: a question card with lettered options and the recommendation" src="screenshots/follow-up-catch-up-phone-light.png" width="300">
</picture>

### The Assistant

The Assistant is one agent that knows every workspace. Click **Start the Assistant** on Home once. Then type in Home's
search box and pick **Ask the Assistant**: it answers from what Follow-up knows, or passes your words to the agent that
owns the work, and says where it sent them. It never merges, approves, archives or posts anywhere, and it starts a new
workspace only when you ask.

Click the Assistant's row on Home or in the sidebar to open its panel: today's message (what to do first, your main
tasks, what changed since yesterday), what's moving right now, and your conversation with it, with a box to ask or give
it a task. On a wide window the message and the conversation sit side by side. **Open full** opens its whole chat.

### The pill

The bar above the message box (the pill) shows what needs you in the chat you're in, with the same actions.

<img alt="The composer pill opened: a question to answer and a repair ready to send" src="screenshots/follow-up-pill.png">

### A PR

Tap a PR (on desktop, its segment in the stack bar too) for its checks, reviewers and Merge. When Merge isn't available yet, the
sheet says what it's waiting for. Follow-up never merges on its own, and Merge checks the stack again first.

A PR link opens the PR on the Pull requests page. To read it beside what you were doing instead, turn on **Open pull
requests beside the view** in Settings → Chats & display. Then any PR link, such as the About link on a question, opens
its description, review conversation, checks and files next to the view. Close it, press Esc or go Back, and you're where
you were, with your typed reply still there. Open full page takes it to Pull requests, and Cmd/Ctrl-click opens the browser.

<img alt="The PR sheet for a PR whose required test check failed" src="screenshots/follow-up-pr-sheet.png">

### Summary and linked items

Each workspace gets a one-line Summary of what it's for. Next to it: the Linear issues, Slack threads and docs it's
about, with who linked each one and why. Paste a link or a key to add one. Agents link what they start from, and a
Linear key counts only once Linear confirms it.

<img alt="A workspace's Linked list: a Linear issue, a Slack thread and a doc, each with who linked it" src="screenshots/follow-up-linked-items.png">

### On a phone

Home is the list and a row opens its detail. Sheets open from the bottom.

<img alt="Follow-up on a phone: Home's list, and a workspace's detail with its question" src="screenshots/follow-up-phone.png">

### With Progress

If you also use the Progress plugin, Follow-up shows each workspace's Progress run on its agent line and Progress
questions in Needs you, and never changes Progress. What shows where, how answers travel and how to turn it off:
[Using Follow-up with Progress](progress.md).

### What it never does on its own

- Merge, turn on merge when ready, request reviewers or archive. Those take your click, or an agent's confirmed plan.
- Answer a question for you. Answers go out only when you send them.
- Wake an agent that's resting to read it. It reads the transcript on disk instead.

Your agents can do anything you can click in Follow-up, after showing you a plan.

## Updates and What's new

Follow-up tells you when a new version is out, and you install it with one click. Home says when any newer stable version
is available, including minor and patch releases; on the Beta channel, betas show only in Settings → General. To have
new versions install on their own when nothing is busy, turn on **Install automatically** in setup or in Settings →
General; nothing installs on its own until you do. **Off** stops the regular checks. Either way, Follow-up checks each
version's npm provenance and hash first, and rolls back if an update fails.

After an update that brings new release notes, Follow-up shows **What's new** once: every version's changes in one
scroll, newest first, each with its date and an **Installed** tag on the one you run. Scroll down for older versions;
each version ends with a **Full changelog** link to its GitHub release, and the open-in-browser icon opens every release. Betas install quietly and don't appear there.
To stop it, turn off **Show What's new after updates** in Settings → General. Release notes are there too, and in
[CHANGELOG.md](../CHANGELOG.md).

Betas are on npm's `beta` dist-tag: `paseo plugin install npm:paseo-follow-up@beta`.

Installed from Paseo's plugin list? You get the versions that list has reviewed, and hear about each when it's there. A
version can be on npm for a while before that. For those and for betas, press **Move to npm** in Settings → General; it
says what changes first, and your settings and tracked work stay. If a reviewed version fails, Follow-up goes back to the
old one, which then comes from npm until the list has a newer version. It never tries the failed one again.
On an npm copy, **Reviewed versions only** in the same place goes the other way: nothing is downgraded, and the next
reviewed version that's newer than yours comes from the plugin list.

A copy run from a Git checkout or a local folder can't update itself. Settings → General still shows the update
settings, greyed out, with the one command that reinstalls Follow-up from npm:
`paseo plugin remove follow-up && paseo plugin install npm:paseo-follow-up` (tracked work stays; display settings go
back to their defaults).

## Helper agents and providers

Follow-up runs a few small background jobs ("helpers") for you. Each one is optional, and Settings → **Agents** shows
what each uses and costs and recommends a model from the providers you have, with **Use recommended** in one click.
Turning Summaries or AI priority off there stops it completely: no model calls, nothing shown.

| Helper | What it does | Runs on |
| --- | --- | --- |
| Summaries | One sentence under each workspace's title saying what it's for, and a short name for each stack on the Pull requests page | Any provider Paseo has |
| AI priority | Sorts Home from Linear, Slack and review requests, about hourly on workdays, and only when something changed | Any provider Paseo has |
| Assistant | One agent you ask about all your workspaces. Starts only when you click Start on Home | A Paseo agent, Claude by default |
| Recovery | Rebuilds a workspace's tracking when Follow-up lost track of it. Runs only when you ask | The main agent's provider, or one you pick |

Claude, Codex and Pi run a job directly. Other providers run it as a short hidden agent. A job that reads other
people's words (AI priority, Compass, Ask, Summaries' linked items and stack names) runs only where it can have no tools at all:
Claude, Codex, Pi, or OpenCode with every tool denied. AI priority reads Linear and Slack through read-only tools and
never posts anything.

## Settings

Settings (the gear on Home, or ⌘K → **Follow-up: settings**) has six pages:

- General: setup, Follow-up's language and its two keys, updates (Tell me, Install automatically or Off; Stable or Beta)
  and the release notes, and where its reports go.
- Connections: GitHub's sign-in, the Assistant on Slack and Telegram, the tools your day is read from with this week's
  plan and when they are read, the MCP endpoint, Send to Paseo, and the plugins Follow-up works well with.
- Agents: which projects and workspaces Follow-up follows, sending fixes, keeping tasks moving (one switch, with its nine
  parts under it), what agents do while a question waits, approving prompts for agents in Bypass or Full access, one fold
  for the rest (pausing fixes, old tasks, the archive review), and the helper agents with their switches, models and costs (Dispatch is the role that starts Dispatch's work).
- Pull requests: the Pull requests page and its Issues tab, how each repository ships PRs (GitHub or Graphite, the merge
  method, how agents handle review comments: fix and reply, fix only so people write every GitHub comment, or off), who
  **Add reviewers** asks, with a default for every repository and a list per repository, and PR statistics.
- Dispatch: the actions it offers (order, show or hide, reset to built-in), which project each Linear team's work goes
  to, and the base branch per project.
- Display: what Follow-up adds to your chats (the pill, cards in chats, agent cards, questions you ask in chat), which
  rows it adds to the sidebar (Follow-up, Catch up, Dispatch, Pull requests), where it shows (header button, Needs-you
  inbox) and what opening a workspace opens.

## Report a bug or request a feature

Ask any agent in Paseo to "report a bug about Follow-up" (or a feature request, or feedback), or use **Report an issue**
in Settings → General, Command-K, `/report-issue` in the composer, or **Report this** on any error. The agent asks what
it needs, checks what it can, and shows you the exact issue before filing it in this repository with your own GitHub
sign-in. It adds Follow-up's version, Paseo's, your OS and recent errors, and replaces private repository names, PR
titles, hostnames, emails and paths with placeholders. Screenshots are uploaded to a public `paseo-issue-assets`
repository in your account only if you say yes for that report; otherwise you drag them into the issue. Without a
GitHub sign-in you get a prefilled link instead. You can also
[open an issue](https://github.com/tomgrin10/paseo-follow-up/issues/new/choose) by hand.

## Upgrading from 1.x

Update as usual. 2.0 copies your data to its new folder and moves itself to the plugin id `follow-up` once, while
nothing is busy; Settings → General says when it's done. 2.0 needs Paseo 0.15 or later. To go back to 1.0.1:

```sh
paseo plugin remove follow-up
paseo plugin install npm:paseo-follow-up@1.0.1
```

1.x's data folder is never deleted, so 1.0.1 starts from where it was before the move.

## Data and access

Paseo plugins run trusted, unsandboxed code on the daemon's machine. Follow-up reads workspace metadata, agent history
and GitHub PR or GitLab merge request status with your existing credentials, and keeps its state in `$PASEO_HOME/plugin-data/follow-up`. It
gives agents scoped tools and installs reversible hooks for Claude Code and Codex. Agents on any other provider
Paseo runs get every feature: the tools, the instructions (in their system prompt on Paseo 0.17, or through a tool on
ACP agents), the turn-end reminders as a message and Wait; see
[hooks.md](hooks.md#other-providers). [data-access.md](data-access.md) has
the full data-access statement.

## Memory on Linux

On Linux (glibc), a Follow-up that stays up for hours can slowly grow in memory: the allocator keeps memory Follow-up
already freed. macOS isn't affected. Three allocator settings in the Paseo daemon's environment stop most of the idle
growth. Every process Paseo starts inherits them.

If a systemd unit runs Paseo, add them to it (the unit name is your own; `paseo` here):

```sh
systemctl --user edit paseo
```

```ini
[Service]
Environment=MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=131072 MALLOC_TRIM_THRESHOLD_=131072
```

Then `systemctl --user restart paseo`. If the unit already reads an `EnvironmentFile=` (say `~/.config/paseo/env`),
put the three `NAME=value` lines there instead. If you start the daemon from a shell, stop it and start it with them:

```sh
paseo daemon stop
MALLOC_ARENA_MAX=2 MALLOC_MMAP_THRESHOLD_=131072 MALLOC_TRIM_THRESHOLD_=131072 paseo daemon start
```

In our test harness (140 workspaces, 45 idle minutes) Follow-up grew about 20 MB without them and 3 to 6 MB with them,
at no measurable CPU cost. On a busy real setup they kept Follow-up flat while idle, but memory still stepped up during
bursts of activity and stayed there: after about 4.7 hours it used 363 MB with them and 375 MB without. To undo it,
remove the settings and restart Paseo.

## Working on Follow-up

```sh
npm ci
npm run verify
npm run test:install
npm run shots          # re-shoots the README images in an isolated daemon
```

Checks run against a separate Paseo home with synthetic agents, never your own. A PR that changes something users see
adds a release-note fragment ([rules](../changes/README.md)), and releases are described in
[releasing.md](releasing.md). [AGENTS.md](../AGENTS.md) is the place to start, with or without an agent: the
architecture, invariants and how to test. Each part has its own page here, such as [Needs you](needs-you.md),
[PRs](prs.md), [Linked items](linked-items.md), [updates](updates.md), [Wait](wait.md) and
[agent tools](rpcs-and-tools.md).
