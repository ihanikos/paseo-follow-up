# Report an issue

A developer asks an agent to "report an issue about Follow-up" (a bug, a feature request or feedback), and the agent
files a detailed issue in [tomgrin10/paseo-follow-up](https://github.com/tomgrin10/paseo-follow-up) through the
developer's own GitHub sign-in. The agent interviews them, inspects or reproduces the problem, dry-runs, shows the
exact issue, and files only after an explicit yes. A **Report an issue** button finds the same path for people looking
for one: it doesn't file anything itself, it opens a workspace for the report whose agent does the work, asks the
developer in Needs you, and archives its workspace when the report is filed, cancelled or fails.

## The shared module: `server/report-issue/`

Vendored from paseo-plugin-kit (`report-issue`): every file starts with the kit version it came from, and CI's
`vendor --check` fails when the copy differs from that tag (vendored-kit-matches-its-tag, `tests/vendored-kit.test.ts`).
Change it in the kit, release the kit, bump the ref in `.github/workflows/ci.yml` and run
`paseo-kit vendor report-issue server/report-issue`; never edit the copy. Nothing in the folder imports Follow-up
(only its own files, `node:` and `zod`). One injected `ReportPluginConfig`: name, repo, tool name, assets folder, the
reporter's GitHub, `diagnostics()` and `redaction()`. One injected `ReportPluginConfig`: name, repo, tool name, assets folder, the reporter's GitHub,
`diagnostics()` and `redaction()`.

| File | What it does |
| --- | --- |
| `server/report-issue/index.ts` | `Reporter`: the three calls (procedure, dry run, confirm), plans (20 minutes, per agent), the no-auth fallback, `manualIssueLink` for the sheet's Open on GitHub, the tool's description and schema. |
| `server/report-issue/redact.ts` | `Redactor`: tokens, emails, IPs, the hostname, the home directory, private repository names and owners, private PR titles. `looksSecret`, the last check before anything leaves. |
| `server/report-issue/render.ts` | Required and recommended fields per kind, the body template, the diagnostics `<details>` block, labels, the prefilled new-issue URL (cut to 7,500 chars), the folder slug. |
| `server/report-issue/github.ts` | Who the reporter is, which repositories are public (cached 6 h), likely duplicates (search, open and closed), the reporter's own recent issues and comments (REST list, for [filing once](#filing-once)), create issue, add comment, and screenshot upload to `<login>/paseo-issue-assets`. |
| `server/report-issue/diagnostics.ts` | The shared environment section (OS, arch, kernel, distribution, Node, gh and whether it's signed in, provider CLIs) and `LogRing`, the worker's recent `[follow-up]` warnings and errors, in memory. |
| `server/report-issue/session.ts` | `ReportSessions`: a report's own workspace (start, `sessionOf`, `end`, archive on the turn end, Don't file it from a dismissed question, `sweep`, outcomes), `reportPrompt`, `agentTitleFor`. |
| `shared/report-issue-sheet/index.ts` | The kit's `report-issue-sheet` module: the sheet's words, `reportWorkspaceTitle`, `reportSubject`, `placeLine`, `ABOUT_LINE`. No imports; vendored beside the client code, checked by its own `vendor --check`. |

### The tool: `report_issue` (`mcp__paseo__follow_report_issue`)

Context cost (invariant `report-issue-costs-no-standing-context`): the description is one line of at most 150 chars
(`MAX_DESCRIPTION`, `reportToolDescription`). The procedure, the template, the redaction notes and the screenshot
consent steps come back in the first call's reply, so they cost context only while someone is reporting. Nothing
is added to the SessionStart hook, tool instructions or MCP resources. The tool is served to root agents and to
contributors (it changes nothing in Follow-up), never to recovery sessions.

1. `{ kind, summary }` → `stage: "procedure"`: the eight steps, the required and recommended fields for the kind with
   what each means, and the optional ones.
2. `{ kind, title, …fields }` → `stage: "missing"` with the list (nothing planned), or `stage: "dry_run"`: the exact
   title, labels and body, likely duplicates, what was redacted, screenshot consent (which files, where), a `planId`.
   Reads only (invariant `report-issue-files-only-after-confirm`).
3. `{ confirm: true, planId, screenshot_consent }` → files it, or comments on `comment_on`, and returns the link. The
   same report already on GitHub returns that link instead ([Filing once](#filing-once)). A
   plan with screenshots refuses a confirm without `screenshot_consent` (true or false), so the choice is explicit
   for every report. Without GitHub auth (no token, or a 401), it returns a prefilled `issues/new` link and the full
   markdown to paste instead, and posts nothing.
4. `{ end: "cancelled" | "failed", reason? }`: a report session only ([Report workspaces](#report-workspaces)). Posts
   nothing; ends the session.

### Report sessions

The module's one hook for a caller that reports from a place of its own (`session: { of, end }`,
`ReportPluginConfig`). `of(caller)` names the tool that reaches the developer (Follow-up: `follow_ask_question`), since
they aren't watching that chat: the procedure then asks only through it, and the dry run carries `ask`, the exact
question to pass on (`reportAsk`: "File this bug report?", the issue's title, its body as the background, and File it /
Change it / Don't file it, File it recommended). `end(caller, outcome)` runs once: after a confirm that filed (or found
it already filed) with the link, after one without GitHub sign-in with the prefilled link (`link`), and on `end`
(`cancelled`, or `failed` with the reason). A caller with no session works as before.

### Filing once

Invariant 165 (`a-report-files-once`). One report is one issue (or one comment). Search indexes a new issue about a
minute late, so the duplicates list can't be what stops a repeat. Every filed body ends with a hidden line,
`<!-- report:<fingerprint> -->`, from the kind, title, fields and target. The dry run and the confirm both look for
the same report in the last 24 h: the worker's own record of what it filed, then the reporter's own issues with that
title or marker, or their comments on `comment_on` with that marker, from GitHub's REST list (`creator=`, `since=`).
Found, the dry run says `alreadyFiled` with the link, and the confirm posts nothing and returns the link (and
`comment_on` for new details).

"Nothing was filed" is said only when it's known: GitHub answered with a refusal (a 4xx), or its list reads back
nothing after a failure. A failure with no answer (a timeout, a dropped connection, a 5xx) may have posted it, so the
confirm looks first and returns the issue if it's there. When GitHub can't be read either, the reply says it isn't
known, and the same report won't post again until GitHub can be read.

Required fields: a bug needs title, what happened, steps, expected and actual (recommended: findings, ending with a
suggested fix, and a workaround); a feature request title, problem and proposal; feedback a title and the feedback.
Labels: `bug`, `enhancement` or `feedback`, plus `via-agent` (created in the repository; GitHub drops labels a
reporter without push access sends, so triage may add them). The body's first line says the kind ("> Bug report filed
by an agent…") for that reason. A title is plain text (`plainTitle`: no markdown marks, no trailing "…"). Diagnostics
rows that say nothing ("unknown", empty) are left out, and a section with nothing left goes too.

The template was checked against the issues people opened in the public plugin repositories (2026-12-05, 24 issues
in 6 repositories): none of the template-made ones kept its kind label; half of all issues named a cause or a
suggested fix and 7 a workaround, which the template had no place for; the link-made one's diagnostics said only
"unknown" and its title carried markdown. Smart Session vendors the same module from the kit.

### Redaction (invariant `report-issue-never-carries-secrets`)

Every field the agent wrote, every diagnostics row and every log line passes one `Redactor` per report:

- tokens (`ghp_`, `gho_`, `github_pat_`, `sk-`, `xox*`, AWS keys, JWTs, bearer headers, `password=`-style pairs,
  credentials in URLs, private key blocks) → `<token>`;
- emails → `<email>`, IP addresses → `<ip>` (not 127.0.0.1), the machine's hostname → `<host>`;
- the home directory and any `/home/<user>` or `/Users/<user>` → `~`;
- private repositories → `repo-N` (full name and bare name), an owner with no public repository → `org-N`, private
  PR titles and workspace titles → `PR-N`. N is stable within a report.

Public repositories keep their names (checked on GitHub; unknown counts as private), and the developer can allow a
name through (`allow_names`). The dry run says what was replaced. If anything still looks like a secret after
redaction, the dry run refuses. Guarded by `tests/report-issue-redact.test.ts` and `tests/report-issue.test.ts`.

When Follow-up can't read the names to hide, nothing goes out: no plan, no issue and no Open on GitHub link
(`no-report-without-the-names-to-hide`). The agent, or the sheet ("Not sent: …"), gets one line with why, and that
nothing was filed. The sheet stays open with the text. A plan is only made after a good read and keeps the text it
showed. A report about a workspace stops the same way when its agents can't be listed, because their titles are among
the names. An agent title of one or two everyday words ("Reviewer", "Fix tests", "Agent 2") isn't hidden: it names
nothing, and hiding it would leave gaps all over the report (`namesSomething`, `server/report-issue-adapter.ts`). Any
other title is, and the developer can let one through with `allow_names`. Guarded by
`tests/report-needs-the-names.test.ts`.

### Diagnostics

Collected only while a report is prepared, never in the background, inside a collapsed `<details>`:

- **Versions and install:** Follow-up's version, channel, install source and update mode, the last update (with
  the stored reason, cut before anything that could be a path, a host or a credential: `server/report-reason.ts`), Paseo's
  daemon version (from server_info), the Paseo CLI.
- **Environment:** OS, arch, kernel, distribution, Node, gh (version, signed in and to how many accounts, never a
  token), Claude Code, Codex, Graphite.
- **Follow-up state** (bugs only): tracked workspaces and Auto-send count, open PRs and repositories, blocked
  batches, PRs that failed to refresh, Following and inbox settings, the update phase, worker uptime, RSS and the
  governor's level, whether tools are native or the bridge, and the last 20 `[follow-up]` warnings and errors.

A feature request carries versions and environment; feedback carries versions only.

### Screenshots

With the developer's yes for that report (`screenshot_consent: true`), the files go to a public repository in the
reporter's account, `<login>/paseo-issue-assets`, created with a short README when missing, under
`follow-up/<date>-<title-slug>/1.png` (contents API; the same report sent again replaces its files in place) and are
embedded with `raw.githubusercontent.com` URLs. The dry run names each file and where it goes and tells the agent to
ask the developer to check the images for private information, since images can't be redacted like text; the
procedure has the agent look at each image and point out anything that looks private first. On no, no auth, a
private assets repository or an upload failure, the issue is filed text-only and the reply tells the agent to give
the link and ask the developer to drag the images in. The body describes every screenshot in words either way.

## Follow-up's adapter: `server/report-issue-adapter.ts`

`followUpReporter` builds the config (repo `tomgrin10/paseo-follow-up`, tool `follow_report_issue`, folder
`follow-up`), the diagnostics above from `follow.updates`, `follow.follow-settings`, `settings.display`, the store,
the governor and the log ring, and the redaction lists (every repository, PR title, workspace title and goal it
knows). `reportPrompt` writes what the sheet sends. The worker (`index.server.ts`) installs the log ring at start and
restores the console at stop.

RPCs, for the sheet:

- `follow.report-issue-place`: where the report's workspace would open. Directory metadata only, so nothing is
  loaded: the project of the workspace the sheet was opened from (else the most recently used workspace with a
  project), and that workspace as the subject. No project, or a host without `features.workspaceMultiplicity`
  (several directory workspaces can't share one root there): no place, and the sheet offers Open on GitHub.
- `follow.report-issue-send`: opens the report's workspace and starts its agent ([Report workspaces](#report-workspaces)).
- `follow.report-issue-outcomes`: reports that ended and haven't been shown, and how many are still open; `seen`
  marks shown ones (the toast).
- `follow.report-issue-link`: the prefilled new-issue link with the redacted versions block, for Open on GitHub.

Parity: `follow.report-issue-send` and `follow.report-issue-place` map to `report_send` (planned: the dry run reads
the place, confirm opens it), `follow.report-issue-link` is `report_issue`'s own no-auth fallback, and
`follow.report-issue-outcomes` is exempt (the toast; the report agent gets the link from `report_issue`).

## Report workspaces

`ReportWorkspaces` (`server/report-send.ts`), Follow-up's adapter over the kit's `ReportSessions`
(`server/report-issue/session.ts`): the project from the directory, the records in Follow-up's own JSON store, the
prompt in Follow-up's words and its questions in the kit's terms. The sheet's words and the title are the kit's
`report-issue-sheet` module, vendored to `shared/report-issue-sheet/` (so the client never imports server code) and
re-exported by `shared/report-send.ts`. Send opens a `directory` workspace on the project's root with its
`projectId` (Paseo's default New workspace, not a worktree), titled "<Kind>: <first words>" (`reportWorkspaceTitle`:
Bug, Idea or Feedback, the first sentence of the text or else of the error, at most 60 characters cut at a word with
"…"; no AI call), and starts one agent there with the report (`reportPrompt` with `session`), on the Assistant role's
provider and its default model. Follow-up follows it at once (`engine.activate`, which waits for the new agent,
invariant 25), so that agent is its main agent and can ask through the question card. When the agent can't start or
the workspace can't be followed, it is archived again and the sheet shows Not sent with the text kept, so a retry
never leaves empty workspaces behind. The report is a row in `reports.json` (the newest 50, at most 30 days).

The agent is in a [report session](#report-sessions): it asks the developer everything with `ask_question`, so the
questions, and the issue before filing, show in Needs you on every surface. File it files; Change it takes the note
and dry-runs again; Don't file it ends it. Filed, cancelled or failed, the outcome is kept and the workspace is
archived when that agent's turn ends (`turnEnded`, from `agent.turn_ended`), or at the next turn end anywhere or
worker start if it couldn't be then (`sweep`). Dismissing the report agent's question (its latest closed one, with
none open) is Don't file it too: once Undo's window has passed, the worker records it cancelled and archives the
workspace itself (`questionsChanged`, from every store change), since the agent never hears of a dismissal. Those and
the failed start's rollback are its only archives (invariant 87). The developer sees the outcome as one toast wherever they are: "Issue filed: <title>" with Open issue, "Ready to
file on GitHub" with Open on GitHub (no sign-in on this machine), "Not filed", or "Couldn't file … : <reason>"
(`outcomeToast`). One watcher per app reads `follow.report-issue-outcomes` when the app opens, then every 30 s only
while a report is open, and marks what it showed.

## Reports to a workspace

Settings → General → Help holds **Send Follow-up reports to**, in a fold named by its value: GitHub issues (the default) or a
workspace on this host that Follow-up follows (`State.reportWorkspaceId`; `follow.report-destination`,
`follow.set-report-destination`; agents set it with `set_report_destination`, planned, whose dry run shows the
current one). A workspace no longer followed, or archived, reads as GitHub, and the setting says so.

While one is set, `report_issue` delivers there instead of filing (the kit's `local` destination, read on every call,
invariant 470): the agent still interviews and inspects, but there is no redaction, dry run, confirm or screenshot
consent, since nothing leaves the machine. `deliverLocalReport` (`server/report-local.ts`) adds a task to that
workspace, "Private bug report: <title>", pending with a now trigger, so it joins the next message to the workspace's
main agent at send time through the normal batch path (sent when that agent is free, Needs you when it can't be). The
message line says where the full record is and that it is private (`reportLine`): never copy its names, titles or
numbers into public text. The record (the fields, the diagnostics unredacted, the subject's local view, screenshot
paths) is a Markdown file in `reports/local/<task id>.md`, which the task's note points at.

The same bug again (the kit's `fingerprint`: the same kind and title) while that task is open adds an occurrence to it
(invariant 471): the file gets an "Occurrence N" section and the note the count, but the task's revision doesn't move,
so its agent gets no second message. Once the task is done or waived, the next report is a new task. A report
workspace's outcome is then `delivered` ("Sent to <workspace>: <title>"), and its agent's prompt asks for no yes. The
sheet's lines and Help's hint name that workspace instead of promising an issue and a yes, and the subject chip says
the report includes everything about that workspace, titles and text too (`shared/report-send.ts`).

`destination: "github"` on `report_issue` still files on GitHub the usual way, for when the developer asks for it.

## The UI: `client/report-issue.tsx`

- **Settings → General → Help:** a **Report an issue** row ("Or an idea or feedback…") with Report.
- **Command Center:** "Follow-up: Report an issue (bug, idea or feedback)" (keywords bug, issue, feature request, feedback,
  GitHub).
- **`/report-issue`** in an agent's composer: the sheet, about that workspace, with the words already in.
- **Error toasts:** every Follow-up error toast gets **Report this**, which opens the sheet with the error attached.
- **The row menu:** **Report an issue…**, last in the menu the panel's ⋯, Home rows and the sidebar
  share. The sheet opens as a bug, already about that workspace ([About a workspace](#about-a-workspace)).
- **The sheet** (`ReportSheet`, a Paseo Modal: a dialog on desktop, a bottom sheet on phones): Bug / Idea / Feedback,
  the error (if any), About <workspace> (a bug only), one text box, one line saying where the report goes and the trust
  line, then Start report. Its body is one height whatever it holds (`SHEET_BODY`; the text box takes what the other
  lines leave), with no list or dropdown inside it. Sent shows "Started <title>" and what happens next, with Open the
  chat. With no place for a report workspace, Open on GitHub opens the prefilled issue instead.
  `openReportSheet()` opens it from anywhere; a host is mounted on Home, the panel and Settings.

2026-12-05, the developer: the sheet grew and shrank with its content, its Send to dropdown popped out past its edge,
and nobody needs to pick an agent for a report. What went:

| Before | After |
| --- | --- |
| Send to: a new workspace, a new agent in this workspace, or one of up to 6 agents | Always a report workspace of its own |
| Default-pick rules (`defaultChoice`: best agent, a new agent for a workspace report) | None |
| Pinned "new" rows, an "Agents · N" header, a list that scrolls on desktop but not on phones (`pickerRows`, `PICKER_MAX`, `pickerScrolls`) | None |
| `follow.report-issue-targets` (agents ranked from the directory) | `follow.report-issue-place` (one project) |
| `/report-issue words` sent the words to that agent | Opens the sheet with the words, about that workspace |
| The developer answered in the picked agent's chat | The questions and the issue arrive in Needs you |
| The report's agent or workspace stayed after filing | Its workspace is archived once the report ends |
| A sheet that grew with an error, the About line and the picker | One height |

### About a workspace

Invariant 154 (`a-workspace-report-files-only-structure`). Opened from the row menu, the sheet shows "About
<workspace>" above the text box: the agent reads that workspace's Follow-up state to diagnose, and the issue gets only
counts and states. It applies to a bug only (switching to Idea or Feedback drops it); × removes it and leaves "Include
<workspace>" to bring it back. The sheet opened from a workspace (/report-issue, the panel) is about that workspace
too (`reportSubject`). It is the subject, never the recipient: the report still opens a workspace of its own, so the
main agent the workspace depends on isn't pulled into diagnosing Follow-up. Send carries `workspaceId`, and the prompt
asks the agent to pass `workspace_id` on every `report_issue` call.

The shared module has one optional hook for this, `subject: { param, read }` (`ReportPluginConfig`): the tool takes
`param` (Follow-up: `workspace_id`) and `read(id)` returns three parts. Follow-up's is `workspaceSubject`
(`server/report-issue-adapter.ts`):

| Part | Where it goes | What it holds |
| --- | --- | --- |
| `local` | the first call's reply only, for the agent | title, goal, status, then what `workspace_status` would carry as short rows (`agentView`, fitted to `REPORT_LOCAL_ROOM` so the whole reply stays under `TOOL_BUDGET`): live PRs (repo, number, title, state, checks, conflict, review, error), tasks, questions and batches whole, finished ones the newest few with counts in `history`; live agents from the directory (never loaded), the main first, at most `PAGE.toolPage`, with closed and archived ones as counts (`agentsFinished`); recent `[follow-up]` warnings naming the workspace |
| `section` | "This workspace" in the bug's diagnostics, redacted again | status kind, following, Auto-send, hold, repairs wait, PR counts by state and draft, checks, conflicts and reviews of open PRs, workflow, refresh errors as codes, last PR read, tasks by status, question counts, batches by state, agent count by provider and the main agent's status, Done age, warning count by code |
| `privateTitles` | this report's redaction list | the workspace's id, title, goal, Done summary, repository, PR titles and branches, task titles and evidence, question text and background; the titles of its agents, archived and background ones too (`AgentRecords.titles`) |

So a quote in a field, or a log line in the recent-errors block, is replaced as well. The section is built from
structure only: nothing in it reads free text. A feature request or feedback carries no section (bugs only).

An agent does the same with `report_send` (planned: the dry run shows `follow.report-issue-place`'s answer; `confirm`
runs the sheet's Send). `fromWorkspaceId` picks the project, `workspaceId` names the workspace the report is about. An
agent reporting for itself uses `report_issue` instead.

The repository has issue forms for people filing by hand: `.github/ISSUE_TEMPLATE/bug_report.yml`,
`feature_request.yml` and `config.yml`.
