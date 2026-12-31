# PRs: workflow, actions, reviewers, deployments, Send to Paseo

## PR workflow: Graphite or plain GitHub

- **Detection** (`shared/pr-workflow.ts`, `server/pr-workflow.ts`, stored in `pr-workflow.json`). `auto` picks
  Graphite only where it's set up: a `gt` executable on PATH, a sign-in token from `graphiteAuthToken`
  (`server/graphite.ts`), and the repository's `.graphite_repo_config`. The shared token reader checks `<config>/graphite/user_config`,
  `<config>/graphite/auth`, then `~/.graphite_user_config`, skipping missing or invalid files. `<config>` is
  `$XDG_CONFIG_HOME` or `~/.config`; Graphite API requests use the same reader. Detection reads only files, never runs
  `gt`, and caches for 10 minutes.
- **What the setting holds.** Workflows (below), the rule, each repository's pick and its deploy check. The first
  start seeds `/fix-pr` into every workflow on the built-in steps when that command or skill exists.
- **Review comments** (`reviewComments`, a workflow's setting; **Fix with**, the
  review-fix command, follows it and hides when it is Off): **Fix and reply** (`reply`, the default and what every install did before) fixes,
  pushes, then answers and closes the threads it addressed; **Fix only** (`fix`) pushes the fix and leaves every GitHub
  comment and thread to people, so no repair title, hook or batch text asks for a reply (`FIX_ONLY_LINE`, invariant
  245); **Off** (`off`) sends no review-comment repairs, and the threads still show on the PR. One workspace's hook text
  covers every repository it touches: any Fix only repository keeps every reply out (`workspaceReviewComments`). With a
  custom command and Fix only, a team's command can open a PR against the feature branch instead.
- **RPCs and tools.** `follow.pr-workflow` and `follow.set-pr-workflow`; tools `pr_workflow` and `set_pr_workflow`.
- **Where the workflow is used.** `scopes.json` carries each agent's workflow, so the hook's and the tools'
  instructions match (`describeAction` in `server/mcp.mjs`). The engine words repairs per repository
  (`TaskWording` in `server/tasks.ts`).
- **UI:** Settings → Pull requests → How they ship (`client/shipping.tsx`). Tests: `tests/pr-workflow.test.ts`.
  End to end: `npm run test:github-mode`.

## Repositories, keys and links (GitHub and GitLab)

`shared/forge.ts` is the one place that knows what a repository and a PR key look like (invariant 334,
`one-forge-module`). A repository is GitHub's `owner/name` or a GitLab project `host/group/…/project` (the host comes
first, with a dot; any depth of subgroups). A PR key is `<repo>#<number>` on both, so `gitlab.acme.dev/platform/app#18`
is merge request !18. Callers parse with `parsePrKey`, `repoOfKey`, `numberOfKey`, `prRef` and `prOfUrl`, validate
with `repoSchema` (or `githubRepoSchema` for GitHub-only features: reviewers, PR stats, Graphite, the browser
companion, Compass trackers) and build links with `prUrl`/`repoUrl`. GitLab's API id for a project is its path,
URL-encoded once (`gitlabProjectId`).

A project's repository (`gitProjectRepo`, `server/daemon.ts`) comes from Paseo's remote key, else the checkout's
`origin`, through `repoOfRemote`. A github.com remote reads as before. Another host counts as a GitLab when it is
gitlab.com, the host in `GITLAB_HOST`, or one `glab auth status --hostname <host>` knows (`server/gitlab-hosts.ts`,
`gitlab-host-check-is-lazy`): asked once per host after the worker's first tick (a no is asked again after an hour),
never for github.com and never during the cold start; until then the project has no repository, as before.
`FOLLOW_UP_GLAB_BIN` points the check at another glab (tests use a fake).

### Reading GitLab merge requests

`Github.observe` is the one funnel every PR read goes through (the engine's ticks, Refresh, Done, PR actions). It hands
GitLab PRs to `server/gitlab.ts` (invariant 335, `gitlab-reads-load-on-demand`), which it imports with a dynamic
`import()` the first time one is observed, so a host with only GitHub PRs never loads it. GitHub's off state, budget,
Graphite and the deploy check don't apply to them; a workspace whose PRs are all on GitLab never says "GitHub off".

The reader runs `glab api --hostname <host> <path>` (an argument array, never a shell; auth is glab's own per host,
`glab auth login` or `GITLAB_TOKEN` with `GITLAB_HOST`; paths from `gitlabMrApi`/`gitlabProjectApi` in
`shared/forge.ts`; a host with a port goes in `GITLAB_HOST`, since glab refuses it in `--hostname`; glab's own update
check is off, `GLAB_CHECK_UPDATE=false`, and so is its usage telemetry, `GLAB_SEND_TELEMETRY=false` (otherwise every call
also POSTs an event to the host's `/usage_data/track_event`), and it runs outside any git directory; its own paging, since `--paginate`
prints each page as its own array) and fills the same Snapshot GitHub's reader does, with `prWorkflow: "gitlab"`:

| Snapshot | GitLab |
| --- | --- |
| `state`, `head`, `base`, `headBranch`, `draft` | `state` (opened and locked are OPEN), `sha`, `target_branch`, `source_branch`, `draft` |
| `trunk` | the project's `default_branch`, cached an hour |
| `conflict`, `mergeStateStatus` | `has_conflicts`; `detailed_merge_status` in GitHub's words (mergeable CLEAN, need_rebase BEHIND, conflict DIRTY, checking UNKNOWN, any other block BLOCKED) |
| `reviewDecision` | `/approvals`: APPROVED, REVIEW_REQUIRED while approvals are left, CHANGES_REQUESTED from `requested_changes` |
| `threads` | `/discussions` that are resolvable and not resolved, every page |
| `failedChecks`, `otherFailedChecks`, `checksPending`, `checksRunning`, `checksSeen`, `checksHead` | the head pipeline's jobs: every failed or canceled job counts, an `allow_failure` one as optional; manual and skipped jobs are nothing reported; a pipeline on another commit is nothing reported on the head yet |
| `mergeWhenReady` | `merge_when_pipeline_succeeds` / `auto_merge_enabled` |

It backs off like GitHub's reader (`dueForRead`, merged and closed MRs aren't read again). A due MR, hot or not,
costs the MR and its approvals (`gitlab-hot-reads-cost-two-calls`): two calls a tick when nothing else changed, not
five. Approvals are read every time because gitlab.com moves no MR field on an approval (checked live; nor on a
resolved thread). The head pipeline's jobs are read again only while the pipeline runs or when it moved
(`pipelinePrint`: head, id, status). Discussions are read again while the last read had an unresolved one (only then can
a resolve change anything), when what tells of a new one moved (`notesPrint`: user_notes_count, updated_at, head, merge
status, state, target), on Refresh (a fresh read), or when the last full read is `FULL_READ_MS` (10 min) old. So an
approval or a resolve shows at the next tick. A Refresh costs three calls an MR (the MR, approvals, discussions; a
finished pipeline's jobs and the project's default branch stand), and a Refresh within `REFRESH_REUSE_MS` (30 s) of an
MR's last read reuses that read (`gitlab-refresh-reuses-a-recent-read`), so pressing it again and again can't spend the
host's pace or get a write rate-limited. An action's own reads read, except during a rate-limit pause, when they keep
the last status with the pause's line like every read; that line is never an unread status, so it never blocks Merge
or When ready (`realPrError`, `gitlab-pause-keeps-the-limited-line`).
A failed read keeps what is known; a 404 says the merge request is
unavailable; no glab says so. A rate limit (HTTP 429, `gitlab-rate-limit-pauses-the-host`) pauses reads on that host,
like GitHub's out-of-budget: each MR keeps its last snapshot with a plain line, "GitLab is rate-limiting requests; status as of HH:MM UTC" (a
Refresh during the pause answers at once with it and makes no call; the line isn't a failed read, so it never makes an
MR hot or forces a full read afterwards), one never read
says when reads resume, and nothing on that host is read, even fresh, until the pause ends. glab 1.132.0 prints only `glab: HTTP 429` (no Retry-After), so the pause is one minute,
doubling while 429s repeat, up to 15; a successful read starts over. When GitLab's 429 carries RateLimit headers, glab
prints `rate limited by <name>, retry after Ns`, and the pause is at least that long.

GitLab has no budget to read, and self-hosted limits vary widely, so Follow-up paces each GitLab host itself
(`gitlab-reads-are-paced-per-host`, `Pace` in `shared/poll.ts`), in the same budgets map as GitHub's accounts (keyed
per forge host, `paceKey`). A host starts at `PACE_START` (60) calls a minute, spent a tick (15 s) at a time; calls
spent past a window come off the next. A 429 halves it (down to `PACE_MIN`) and starts the pause above; after
`PACE_QUIET_MS` (3 min) with no 429 in which the pace held a read back, it grows by a quarter (up to `PACE_MAX`). The
developer's Refresh, foreground reads (agent tools, actions) and writes never wait on it and go first; they still
count. Background reads go to hot MRs (never read, moving, busy or watched) before settled ones, longest unread first,
while the window has the MR's likely cost left; an MR held back keeps its last snapshot, so its age shows as GitHub's
does, and one never read says its first read is coming. There is no setting.

A host that sends GitLab's RateLimit headers paces background reads by its own numbers instead of that guess
(`gitlab-reads-follow-the-host-budget`, `ServerRate`, `paceRoom` in `shared/poll.ts`). gitlab.com's limit is per user
(`burst_traffic_per_user_free_plan`, 100 a minute) and shared with everything else on the account: agents' own glab
calls, a browser tab. Every Follow-up `glab api` read runs with `-i`, and `glabInclude` strips the status line and
headers before the JSON, keeping RateLimit-Limit, -Remaining and -Reset (Unix seconds) on the host's pace. Background
reads go while Remaining, less the calls they reserve, stays at or above `GITLAB_RESERVE` (20), and stop below it until
Reset, so the developer's own actions keep that much; after Reset they assume the full Limit until the next answer
says otherwise. Refresh, foreground reads and writes never wait on it. A host that sends none (self-managed may not)
keeps the fixed pace and its 429 halving, and a 429 still pauses any host. Under the reserve, an action (Merge, When
ready on or off, retarget, reviewers: prepare and confirm, and When ready's own pipeline check) reuses an MR read 30 s
old or newer (`REFRESH_REUSE_MS`) instead of reading it again, so the reserve goes to the write
(`gitlab-actions-spare-the-reserve`, `ObserveOptions.action`); the merge is pinned to the reviewed head either way.

`wait_for_checks` follows GitLab merge requests from these reads. The PR sheet links the
merge request on GitLab (never Graphite, `viaGraphite`). Tests use `tests/fixtures/fake-glab.mjs` with
`tests/fixtures/glab/` (`tests/gitlab.test.ts`). The fake answers per method too (`"<host> <METHOD> <path>"`),
logs each JSON body (`--input`) and upload (`--form`), answers raw bytes (`{"$file": path}`) and counts new ids
(`{"$next": "id"}`), which `tests/pr-review-gitlab.test.ts` uses for draft notes, uploads and approvals.

### Reading Forgejo pull requests

A Forgejo repository is `owner/name`, the same shape as GitHub's, so a key can't say which forge it is on. Follow-up
reads every `owner/name` PR on GitHub first; a PR GitHub couldn't read (an error and no complete status) is then asked
about through the paseo-forgejo plugin, when it is installed (`server/forgejo.ts`, invariant 1893,
`forgejo-reads-through-its-plugin`). The call is `callPlugin("paseo-forgejo", "forgejo.items.detail",
{ owner, repo, number, kind: "pull", force })`, `force` only on a Refresh. Its answer becomes an ordinary snapshot:
state, URL, head, branches, mergeability as `conflict`, reviews as `reviewDecision` and `changesRequested`, and the
Forgejo Actions commit statuses as `failedChecks`, `checksPending`/`checksRunning`, `cancelledChecks` and
`checksSeen`. A `checksError` leaves the snapshot incomplete (Status unavailable), never "passed".

- **Zero effect without the plugin.** Whether it is there comes from Paseo's plugin list (`forgejoInstalled`, the
  worker's one shared, cached read), read only when GitHub left a PR unread. Not listed, disabled or not running:
  the plugin is never called and GitHub's observation stands unchanged (`tests/forgejo.test.ts`).
- **A repository it answered for skips GitHub.** It is remembered in memory, so GitHub isn't asked (and doesn't 404)
  on every pass; a restart or a removed plugin forgets it and GitHub is asked again first.
- **GitHub off speaks only for GitHub PRs.** A workspace whose PRs are all in repositories paseo-forgejo answered for
  shows no "GitHub not connected" line (`Github.onForgejo`, read by the engine); a workspace with any GitHub PR still
  does.
- **Pace.** An open PR is read at most every 30 s in the background (hot, fresh and Refresh reads every pass); a
  merged or closed one isn't read again. A failed read keeps the last known status with one line saying Forgejo's
  status is unavailable.
- **Read-only.** Nothing writes to Forgejo; PR actions on these PRs stay as they were.
- **The contract.** paseo-forgejo's RPC isn't published where Follow-up can read it, so `forgejoPullSchema` is the
  shape this reader expects (from #981), lenient about extra fields and a few aliases; anything it can't read leaves
  GitHub's observation as it was.

### Acting on GitLab merge requests

Every surface writes a GitLab merge request as `!49` (on GitLab `#49` is an issue) and a GitHub PR as `#49`: the
reference comes from shared/forge.ts (`refOf`, `prRef`, `fullRefOf`; invariant 346, `forge-refs`), never a
hand-built `#${…}`. Counts say "MR" when every change counted is on GitLab ("Merge 2 MRs", "0 of 2 MRs merged",
`changeNoun(...).short`), else "PR"; a bare `!49` in text links a tracked merge request.

Invariant 336 (`gitlab-writes-go-through-glab`). A GitLab merge request ships the way GitHub mode does: the forge
merges it, with no Graphite between (`forgeMerges` in `shared/pr-actions.ts`, true for `prWorkflow` github and
gitlab; `forgeName` says which in every sentence). So merge readiness is GitLab's own verdict through the same
`mergeBlockers` (a blocked `detailed_merge_status` with nothing else named reads "A GitLab merge check"), and Needs
you offers Merge on an approved, mergeable MR. Every write goes through `Github`'s write funnel, which hands a GitLab
key to the GitLab module (`gitlabWriter`, the same on-demand `import()` as the reader), so `server/pr-actions.ts`
never imports GitLab code and GitHub's off state never gates a GitLab action (`needGithub`, `githubFirst` take the
repository):

| Action | glab (an argument array, `--repo <project URL> --yes`) |
| --- | --- |
| Merge | `glab api --method PUT …/merge_requests/<iid>/merge -f sha=<head>` (`-F squash=true` when chosen), bottom to top like GitHub mode |
| When ready on | the same call with `-F auto_merge=true -F merge_when_pipeline_succeeds=true` (the older key for self-managed GitLab before `auto_merge`): merge when the pipeline succeeds. Never `glab mr merge --auto-merge`: glab 1.132.0 asks for auto-merge only while the deprecated `pipeline` field runs, which gitlab.com leaves null, so it merged at once. GitLab itself merges at once when no pipeline runs, so When ready is refused up front without a pipeline running on the MR's head; one on an older commit counts as none (`GITLAB_NO_PIPELINE`, `gitlabPipelineOnHead`, `gitlab-when-ready-needs-the-head-pipeline`; `Gitlab.autoMerge` reads the MR fresh before the call). Should GitLab merge it at once anyway, that counts as a merge ("Merged !N.") and a stack's next MR still gets When ready (`gitlab-merged-at-once-is-a-merge`) |
| When ready off | `glab api --method POST projects/<id>/merge_requests/<iid>/cancel_merge_when_pipeline_succeeds` |
| Retarget a stacked MR | `glab mr update <iid> --target-branch <trunk>` after its parent merges, when GitLab didn't |
| Add reviewers | `glab mr update <iid> --reviewer +<username>` (usernames only; GitLab has no team reviewers) |
| Approve | `glab api --method POST …/merge_requests/<iid>/approve -f sha=<head>` (invariant 409): a push since is GitLab's 409, "New commits on it since you looked, so nothing was approved. Look again first." (`GITLAB_PUSHED_SINCE`) |
| Undo Approve | `glab api --method POST …/merge_requests/<iid>/unapprove` (`pr_batch unapprove`, GitLab only) |
| Submit a review | one `POST …/draft_notes` per comment, then `POST …/draft_notes/bulk_publish` (invariant 410; see [GitLab reviews](#reviews-on-a-gitlab-merge-request)) |

The merge method is the repository's saved one: squash sends `squash=true`; merge, rebase or none saved sends nothing,
so the project's own merge method and squash setting apply. Auto-merge needs no repository switch (`autoMergeAllowed`). A refusal is
certain only with evidence (`gitlab-write-certain-only-with-evidence`): a 4xx from GitLab quotes it ("GitLab refused
it: …"), and when GitLab wasn't reached (glab missing, "no such host", "connection refused") it says so: "Couldn't
reach <host> (connection refused), so nothing was merged." Everything else is uncertain and the follow-up read
decides: every 5xx (500, 502, 503, 504), glab killed on the timeout, "context deadline exceeded", and a Go error after
the request went out (EOF, a GOAWAY, a broken pipe). A 429 (`glab: … (HTTP 429)`) on any write is certain too, since
GitLab refused before doing anything: "GitLab is rate-limiting requests right now; nothing was merged. Try again in a
minute." It also starts the host's read pause (`gitlab-rate-limit-pauses-the-host`), and a stack's child merge isn't
retried into the pause. The
reader fills `reviewers` (asked, approved, the author), so Add reviewers is confirmed from the MR and a team-review
repository's MR with nobody asked shows Add reviewers. Reviewer suggestions stay GitHub-only: the picker takes typed
GitLab usernames and says "Suggestions aren't on GitLab yet."

Agents in a GitLab workspace get PR-workflow mode `gitlab` (`AgentMode`, `PrWorkflowStore.agentMode`; agent-facing
only, never a Settings choice): `glab mr create --draft --fill --yes`, the merge
request's unresolved discussions through `glab api`, and a checks line and polling nudge in glab's words
(`checksLineFor`, `pollsGitlab`). `register_pr` takes the merge request's `url` in place of `repo` and `number`, and
submissions count `glab mr create`'s URL line as ownership evidence (`server/submissions.ts`). Still GitHub-only, each
said where its control would be: Graphite, merge queues and deploy checks (Settings → Pull requests → How they ship: "aren't on
GitLab yet"), PR statistics ("PR statistics aren't on GitLab yet."), and reviewer suggestions. Guarded by `tests/gitlab-writes.test.ts`.

## Without GitHub (optional integration)

GitHub is optional (invariant 110, `works-without-github`). `GithubSetup` (`server/github-setup.ts`, one per worker:
`githubSetup()`) says whether it is on: a `gh` binary (`FOLLOW_UP_GH_BIN`, `/usr/bin/gh`, else PATH) that hands out a
token (`gh auth token`), or an explicit `GH_TOKEN`/`GITHUB_TOKEN`. It checks once on first use; while off it looks
again at most every `LOOK_MS` (30 s) with stat calls only, and checks again (one spawn) only when something that could
turn it on changed: a `gh` on PATH, gh's `hosts.yml` (written by `gh auth login`), a token variable. A token GitHub
later refuses (`invalidate`) checks once more. gh says "no oauth token found" both when nobody is signed in and when
its keyring can't be reached, so when it gives no token the setup reads `hosts.yml`: an account still named there is
unknown, not signed out. GitHub stays on, PRs keep what was known, never-read ones say gh didn't hand over its login,
and gh is asked again at most every `LOOK_MS`. So nothing spawns, retries or logs while it's off, and installing gh and
signing in is picked up without a restart.

- **Reads.** `githubApi()` takes the setup: while off every call (`graphql`, `rest`, `restAs`, `accounts`, `send`)
  throws `GithubOffError` (`shared/github-setup.ts`) before any token lookup or request.
- **The poller.** `Github.observe` reads nothing while off; each PR keeps what was known, with `PR status needs
  GitHub. …` as its error, and the engine sets `Workspace.githubOff` (`missing` or `signed-out`) on a workspace with
  PRs. The Pull requests card says it in the budget line's slot (`githubOffLine`), `workspace_status` carries
  `githubOff`, and no repair is made from a status nobody read.
- **Actions and tools.** Merge, Merge when ready, Add reviewers, reviewer suggestions and `wait_for_checks` answer in
  one line (`githubOffText`: what needs GitHub, what's missing, how to turn it on) before waiting on the worker's start;
  writes also need the `gh` binary (`writeOff`). Remember on Add reviewers still saves.
- **Background.** PR stats' sync doesn't start, the ranker's review requests count as off (not failed), the brief's
  GitHub source says how to turn it on, and the Summary leaves out PR bodies quietly.
- **Setup.** The readiness check's GitHub row is `off` (optional) with Get the GitHub CLI, or Sign in to GitHub and `gh auth login`.
- **On screen.** The panel header's line says "Not checking GitHub" and its Refresh ("Check GitHub again") checks
  once at once (`follow.refresh` runs `GithubSetup.check` first); Home's Sources line says GitHub isn't connected or is
  signed out.

### Signing in from Settings

Settings → Connections → GitHub (`client/github-signin.tsx`, `server/github-signin.ts`, invariant 1304) signs this
computer in with GitHub's one-time code. It is drawn only while no login works; the
Pull requests card, Settings' Pull requests page and setup's
GitHub row link to it.

- **When.** `follow.github-signin` `read` looks at the login: none (`signed-out`), every one refused with a 401
  (`refused`: gh's active account, then the others) or ended as gh itself says, no `gh` (`missing`, with GitHub's install page), or a `GH_TOKEN`
  GitHub refuses (`variable`: gh can't sign in over it, so it only says what to do). A gh that names an account but gives no
  token (`no-token`: a locked keyring, its time limit, or a login that is gone) with no other account that works says to
  unlock the keyring or sign in again, with Check again and Sign in. gh says that a login ended only once
  (`GithubSetup.ended`), then deletes it; from then on that and a locked keyring look the same to it. `keyring` false (`hasKeyring`: Linux without a session
  bus address) says instead that Paseo can't reach the keyring, and what helps then. No answer from GitHub counts as on.
  A look is kept a minute and made only while the section is on screen.
- **No waiting.** Every call answers at once with what is known; `looking` says gh and GitHub are still being asked, and
  the page reads again until they answered.
- **The press.** `start` runs `gh auth login --hostname github.com --web` in the environment the reads use, takes the
  code out of what gh says, and nothing else: `gh` asks GitHub, keeps the token and exits. It asks for `repo`,
  `read:org` and `gist`, the least gh takes, and without `--git-protocol` leaves git's settings alone. A login that
  works is never replaced; another account's login stays beside the new one. Under the code stands which account the
  computer was signed in as. gh from 2.101 is told to keep the code off
  the clipboard of the computer it runs on (`--clipboard=false`; an older gh may not know the flag, so a gh that doesn't say
  its version isn't given it).
- **A sign-in in a terminal meanwhile.** gh reads its list of accounts when it starts and writes all of it back at the end.
  So while the code waits, `hosts.yml` is looked at every second; when it changed, our gh is stopped, and the row shows the
  login there is now, or that the sign-in didn't finish. Once GitHub has said yes gh is never stopped, as it may be writing:
  a terminal sign-in in the second or so before that can still be written over.
- **The end.** Exit 0 ticks the row, forgets what was known of the accounts (`AccountReads.forget`) and reads the PRs.
  Otherwise the row says why (ran out, cancelled on GitHub, no connection, gh's own words without codes or tokens) with
  Try again. Cancel and the worker's stop end `gh`.
- **Agents.** No tool reaches it and the code is in no view, log or status an agent reads.

#### Another account

Inside the GitHub row, once a login works: Add another account signs in one more, for Follow-up alone (invariant 1404,
`server/github-accounts.ts`). Agents and the terminal keep the computer's own.

- **Where it lives.** One gh folder for each account, `gh/<login>/` in Follow-up's data folder, with gh's normal storage: the
  keyring, or a file in that folder where there is none. Its token is always asked of gh, the computer's own login first
  where it has one for that account. Reads try the computer's
  accounts first, also for an owner of the added account's name (`ownerOrder`). One the computer has as well counts as
  the computer's.
- **Writes.** A comment, review or merge on a repository only the added account can see is made as that account. While
  one of the computer's accounts can see it, it is made as that one (`settle`).
- **The computer's gh stays as it is.** gh's keyring has one entry that every gh folder shares, the active account's
  token, which gh extensions read (`gh auth token --secure-storage`). A sign-in or sign-out in our folder changes it. So
  right after each one `gh auth switch --user <the account active there now>` runs in the computer's own folder, which
  writes it back. If that fails, the row says so with the command for the account active now, and goes once it worked.
- **Signing out.** From 2.106 `gh auth logout` first asks GitHub to end the token. When that fails (no connection, or
  GitHub ended it already) it keeps the login, so the same runs again with `--no-revoke`. It also has git forget its saved
  login for github.com, which is the computer's, so in our folder git gets no credential helper to ask.
  gh reports success also when it can't reach the keyring, and the login stays there. So nothing is signed out while gh gives
  neither that account's token nor the computer's own; the account stays listed, and its row says why.
- **Expiring logins.** From 2.108 gh's logins run out after some hours and gh renews them by itself, ours in our folder. One
  GitHub refuses to renew gh deletes, and the row says to add it again. A locked keyring looks the same, so that is said only while gh
  gives the computer's login from the keyring, or when ours was in the folder's file (`plain` in that folder, written when it was added).
- **When not.** gh before 2.75.0 (its plain `gh auth token` could show the new account), a `GH_TOKEN` or
  `GITHUB_TOKEN`, or an active account gh has no token for: nothing is started.
- **An account the computer has** isn't added. gh keeps one token for each account in the keyring, so signing in to it
  again leaves the computer with the new one. Where the login is in gh's file, the computer keeps its old one. The page says
  it may be the new one, also when only a later try finds out; the line under the code says to switch accounts on
  GitHub first. If the computer signs in later to one of ours, its row says so and Remove deletes only our folder. If the computer signs that account out, ours goes with it, and its row says to add it again.

**When gh fails or the worker stops.** What is still to do is on disk, in `gh/`: `.new-…` is a sign-in, kept once an
account is in it; `.old-…` is one to sign out and delete; `put-back.json` stays until neither is left and the computer's
gh was switched back. Only gh's own "could not find key" means there is no account: an error, a config it can't read or
no answer in time is never that. What is left is tried again at the worker's start, before the next Add, and while the page
reads: one try at a time, the next 5 seconds after the last one ended, so with a gh that hangs a press waits for one try at
most. The page keeps reading while anything is left. Once gh answers, every row ends with the computer's gh as it was and no login that nobody lists,
but for the limits below.

| Step | gh's command | gh says no, or gives no answer | The worker stops there | In the end |
| --- | --- | --- | --- | --- |
| Add | version, active account, its token | Nothing on disk. "Nothing was changed" | Nothing on disk | Not added |
| Signed in | the account signed in; the computer's accounts | `.new`, note. The sign-in didn't finish; asked again | `.new`, note | Added |
| | the active account; the switch back | `<login>`, note. Added, with the command | `<login>`, note | Added |
| Cancel | the account signed in; the computer's accounts; its token; sign-out | `.old`, note. Nothing | `.old`, note | Signed out |
| | the active account; the switch back | Note. The command | Note | Signed out |
| Remove | the computer's accounts; the active account | `<login>`. Its row says nothing was removed | `<login>` | Still there |
| | its token, then the sign-out | `<login>`. Its row says why. No token alone doesn't stop it | `.old`, note | Still there; signed out if the worker stopped |
| | the switch back | Note. The command | Note | Signed out |

A Cancel is honoured until the account moves to its own folder; after that the page shows the account. The added accounts stay
listed, each with Remove, while the computer's own login is signed out or refused; only Add needs one that works.

Known limits:

- An account switch or a sign-in in a terminal in the moment between our look and our command (one start of `gh`) can be undone by it.
- gh empties `hosts.yml` before it writes it. Read in that instant, the computer has no accounts, so removing one it has as well signs it out there too.
- Where the computer's login is in gh's file and ours in a keyring that can't be reached, a sign-out leaves ours there: gh reports success, and nothing tells it from a login that is gone. The same while the computer is signed out: refusing then would keep an account that is really gone from ever being removed.
- If the computer's last account is signed out in a terminal while the code waits, there is no account to switch back to, so the keyring's shared entry keeps the added account's token until the computer signs in again.
- Two Follow-ups of one user (two Paseo homes) share the keyring: removing an account in one signs it out in the other.

`tests/github-add-account-steps.test.ts` is that table, on a model of gh. `tests/github-add-account.test.ts` shows it with the real `gh` on a keyring of its own (`tests/support/gh-lab.ts`), comparing
hashes: sign-in, removal, GitHub not ending the token, a login that runs out, a worker killed half way, a switch by the person meanwhile, a login kept in gh's file, and the
same account signed in on the computer later. It skips where gh is missing or before 2.75, or without D-Bus or GNOME's keyring; `GH_LAB_BIN` runs it on another gh. CI's full run installs them; a draft's quick run doesn't.

`tests/github-signin.test.ts` runs the real `gh`, in a temporary folder, against an invented GitHub.
Review scene: `node scripts/screenshots.mjs --only github-signin` (and `github-signin-variable`, `github-signin-locked`, `github-signin-no-keyring`, each in a run of its own).

Guarded by `tests/works-without-github.test.ts`, `tests/works-without-github-worker.test.ts` (the real worker with no
gh) and `npm run test:no-gh` (a real daemon, gh missing and signed out).

## Workflows

A **workflow** (`shared/workflows.ts`, `pr-workflow.json` version 2) is one named bundle of every shipping setting:
the shipping tool (`ship`: Auto, Graphite, GitHub), the merge method (`mergeMethod`; null is each repository's own
default on GitHub, and a method a repository doesn't allow falls back to it), Review (`review`, below), Review comments
and Fix with. Each repository uses exactly one workflow, with no per-field overrides: a repository that should differ
gets a workflow of its own (Duplicate, then edit). The deploy check stays per repository, since it names that
repository's services.

Which workflow a repository uses (`workflowFor`, with why: `repo`, `own`, `other`):

- **Picked for it** (`repos[x].workflow`): always wins.
- **Else the rule** (`rule.own`, `rule.other`): repositories whose owner is one of the developer's GitHub logins (every
  gh account, read from `gh auth status` through `githubApi().accounts()`, never waited on by a reply;
  `PrWorkflowStore.refreshLogins`) get `rule.own`, every other repository `rule.other`. A login is a user account, so
  an org's repository is never your own; a fork under your account is, while a PR from it into an org's repository
  belongs to that repository. A repository Follow-up hasn't seen yet follows the rule with no entry. Until the logins
  are read, every repository counts as other.

A fresh install has **Team review** and **Agent merges** (the same with No review), and the rule puts both kinds of
repository on Team review: opt-in, so nothing starts merging itself (`own-repos-are-opt-in`).

**The move from version 1** (`fromV1`, on read; the file is rewritten on the next change): the default becomes Team
review (and both rule slots), and each repository that set anything is grouped with every repository whose settings
come out the same into one workflow, named after what differs ("Graphite · Rebase"; 16 repositories set to No review
become one Agent merges). Every repository, and every new one, ships exactly as before
(`a-repository-keeps-its-settings-across-the-move`, `tests/workflows.test.ts` over a varied invented config).

**Changes** (`applyChange`, the one path for a Settings control and a confirmed `set_pr_workflow`): `define` (a copy of
`from` with changes), `edit` (rename or change a setting; every repository on it follows), `delete` (its repositories go
to `moveTo` or back to the rule; one the rule uses needs `moveTo`; the last one stays), `repo` + `workflow` (null: back
on the rule) and `rule`. The older per-repository fields still work (`setting`, `mergeMethod`, `review`,
`reviewComments`, `reviewFix`, `steps` with `repo`; null is the rule's value): the repository moves to a workflow equal to its
own with that change, an existing one or a new one named after the difference, and back to the rule when that equals
the rule's. Setup's shipping step and the Needs-you "Let the agent merge" link use them. Without `repo`, `default`,
`reviewComments` and `reviewFix` edit the rule's workflow for other repositories.

**Settings** (Settings → Pull requests → How they ship, `client/shipping.tsx`): the workflow for your own repositories
and for everyone else's, each with what it does in one line; then only the repositories that ship differently (a workflow
of their own, a merge queue, a deploy check), each a workflow picker ("By the rule · Team review" first) with why and
what it ships with; a search that adds another; and Ways to ship, one fold with every workflow (Ship with, Merge method,
Review, Review comments, Fix with; Rename, Duplicate, Delete, with Delete refused up front and the reason when the rule
uses it) and Check again. `pr_workflow` reads the same
(`workflows` with counts, `rule`, `logins`, rows with `workflow` and `workflowFrom`).

## Review mode

A workflow's Review is **Team review** or **No review**:

- **Team review:** Follow-up asks you to add reviewers and to merge.
- **No review:** The agent merges its own PRs once checks pass. Follow-up never asks for reviewers or a merge there,
  and a merge flags nobody. It is about whom the agent asks, not about what the repository asks for: a branch rule or a
  merge queue that waits for a person's approval still does, and no card says "without a review".

`agentMerges(pr)` (`shared/pr-workflow.ts`) is the one rule: the PR's register_pr `agentMerges` answer wins
(false hands one merge back), else the review of the repository's workflow decides. It reads the process-wide review
rules (`setReviewRules`, from `configReviewRules`: the rule's two reviews, the logins, each picked repository's review
and workflow id); `reviewOf(repo)` returns the mode and why (`repo`, `own`, `other`). `reviewersMissing(pr)` builds on it: the panel's PR rows and the PR sheet show "No reviewers" only for
a PR someone will be asked to review. The worker fills it from `pr-workflow.json` first thing in `ready`, before the first tick, and on
every save. The client fills it from `follow.reviewer-settings` (`review`; an older worker sends only `noReview`), and from each `follow.inbox-list`
answer the PRs that hand their merge back (`handedBack`). The daemon withdraws an add-reviewers flag on its next tick;
the client doesn't wait: its inbox store hands every surface rows through `withoutWithdrawnAsks` and the brief cards
read the daemon's brief through `liveBrief` (`shared/brief.ts`, which `briefAsks` builds on, so the done-brief rule and this one compose in one place; both keyed by `agentMergesKey`), so the ask leaves the pill, the
inbox row, Home and the panel count the moment the repository flips, and comes back on Undo. The agent's instructions
follow the mode: `scopes.json` carries `workflow.noReview`, true only when every repository the workspace touches is
No review, and the hook and the tools say when the agent merges instead of who takes these steps otherwise (`STEPS_ASK`):
once every required check, or every check when none is required, passed or was skipped on the PR's newest commit. Missing,
pending or cancelled is not passed. A repository that has no checks at all still merges; none reported yet after a push is
not that. Stricter rules of the repository win: the agent says so and leaves the PR unmerged. The sentence is written
once, `MERGE_ONCE` in `shared/agent-text.mjs`.

Set it on the workflow, by picking a workflow for the repository, from the Needs-you reviewers or merge row ("Let the
agent merge in <repo>", with Undo: `useSetReviewMode`, `client/review-mode.tsx`), or with `set_pr_workflow` (a dry run
first, then `confirm`). Undo puts back the workflow the repository had picked, or the rule. Invariant
`a-no-review-repo-never-asks-for-review-or-merge`, `tests/review-mode.test.ts`, `tests/workflows.test.ts`.

## Agents ask first

An agent takes a step on a pull request only when the repository's PR workflow lets it, when the developer asked that
agent for that step, or when they press the card that asks (invariant `a-pr-step-needs-permission`). The steps and what
allows each are one table, `shared/pr-steps.ts`:

| Step | On its own when |
|---|---|
| Mark ready | the workflow says so, or No review |
| Back to draft | the workflow lets it mark ready (No review alone doesn't) |
| Ask for a review, take one back | the workflow says so, and the call names saved reviewers |
| Comment | the workflow says so |
| Labels | the workflow says so, or No review |
| Assignees | the workflow lets it change labels (No review alone doesn't) |
| Change the base branch | the workflow says so, or No review |
| Close and reopen | the workflow says so |
| Merge, merge when ready, queue, fast-track, a label that merges | No review only |
| Push to its branch, bring it up to date, title and description | always |
| Reply to and resolve review threads | Review comments says Fix and reply, and the developer picked that agents do it; else [one card](#answers-on-review-comments) |
| Review, approve | never by a setting |

A setting covers only pull requests of the developer's own accounts, never somebody else's. Free: opening a draft,
rerunning checks, and turning off a merge or leaving a queue, which needs a `reason` the developer sees.

- **One gate.** `StepGate` (`server/pr-steps-gate.ts`) runs in the worker right before the act, for every tool in
  `TOOL_STEP`. `rpc-bridge.ts` refuses an agent's call of a `PR_WRITES` RPC that didn't come through it. What can't be
  read (the workflow, the chat, whose pull request it is) counts as no.
- **The developer's word** is a message of theirs to this very agent, read as for the Assistant
  ([ai-roles.md](ai-roles.md#the-assistant-beta)) with the words in `server/step-words.ts`. It is one to the agents that
  agent started too, by Paseo's parent link, for 7 days (`StepGateDeps.family`): their messages to all of them are read in the order
  they were written, so a later no takes back what was allowed, and what one of them used is used. The prompt an agent started another one with takes nothing back, so a word
  given before that start counts for the new agent too. That holds for the very first message only, when the chat was read from its start,
  they didn't type it themselves and Paseo joined no other message to it. A no in that prompt is the other agent's, and isn't read. A chat is read 400
  rows back, and 1,200 when that isn't enough. In a chat that was cut there, a permission from another one counts only when it is
  newer than the oldest row read. "It" is the pull request
  of the agent it was said to, and the child's when that one has none. An agent above that isn't loaded, and whatever is above it, allows
  nothing: reading its chat could make Paseo start it again (`agentsAbove`). An agent without a parent
  asks. What an agent says they said counts for nothing. A message counts as theirs when they typed it in Paseo's app or Follow-up delivered it for them;
  anything else, a message sent from a terminal too, asks first (`only-their-message-counts`). That holds for every box Follow-up draws too (`tests/what-they-type-in-follow-up-counts.test.ts`). A message allows a step on a pull request once, also after a restart. It is
  read from Paseo's chat, which keeps it through a compaction, so nothing else keeps their words.
  What a program sends the chat takes none of it back: a request to compact (`/compact`, with instructions too), Follow-up's own
  checks, scheduled tasks and repairs, and Paseo's "Resume working." (`tests/a-compaction-takes-nothing-back.test.ts`). A no typed
  behind `/compact` in the app does.
  "It", with no pull request named, counts only when it can be just one: a second one open now, or one that was still open when they wrote it, is a card. A branch counts exactly as they wrote it, a label in any case but with its punctuation. A register_pr
  `agentMerges` answer is no permission.
- **The card** ("Mark acme/shop#12 ready for review?") says the step and the pull request in the worker's words, with
  **Do it** and **Not now** (and Always, below). The press runs exactly that once and the agent hears how it went. A pull request that was
  merged or closed since says so and nothing runs. A new commit ends a card that merges; any other step still runs, since agents often push while a card waits. On several pull requests the card names each one's own people. Asked twice it is one card; after Not now, or once the developer removed the card, it takes the
  developer's own words (the newest of their decisions counts, and Undo brings a removed card back). A card that closed by itself is no answer: the step is asked again. A call that names no reviewers never runs by the setting alone: without their own word for it, it is a card with the saved or last asked people as a suggestion. No agent can answer, close or imitate it. An agent Follow-up doesn't follow gets a plain no.
- **What is saved.** A workflow's `steps` holds only what the developer set, each step `agent` or `ask` (`ready`,
  `reviewers`, `comment`, `labels`, `retarget`, `close`, `reply`). A missing step, or a word or step this version doesn't
  know, asks. A change names only its own steps. For `reply`, missing also means nobody chose yet (`replyChoice`): neither a
  saved Fix and reply nor a saved review command counts as a choice. A version from before `steps` keeps the file's other
  settings, but drops `steps` on its next save.
- **Replies for one start.** Starting an agent on a pull request from New can also allow replies on it: `reply` on
  `follow.dispatch`, which no tool takes. The worker reads the open threads right then (`server/open-threads.ts`: each one's
  newest comment, all of them or an error) and keeps them as the record's `allows`. It covers that agent, that pull request
  and those threads, one reply and one resolve each, while nobody wrote since (`DispatchService.allowedFor`, `startAllows`); any other answer waits on [the card](#answers-on-review-comments). An agent's
  start, a held plan and one another host handed over never get it. When the threads can't be read the agent starts
  without it, and the answer says so (`replyAsks`). The first message says it may reply, except with Send as is, which adds nothing. In New it is the switch **Reply to them too**, off whenever the form
  opens. The preview offers it (`mayReply`) only for the developer's own pull request with open comments, where agents ask first.
- **In Settings** (Pull requests → How they ship → one workflow) **Agents on their own** is one closed row that names
  the steps that are on, with a switch for each inside. What No review brings is on and locked there; it brings labels but not assignees, so that switch stays free, and off takes the setting away again (`null`). **Review comments**
  says "Not chosen yet" until somebody picks. The view always carries `steps`, so for a host without it none of this is shown
  or written. Beside the row stands what the guard can't see, and Codex's unreviewed hook while the host says so (`codexUnguarded`).
- **Always in this repository**, the card's third and quieter button, saves the step's switch for that repository and then
  takes the step (`alwaysChange`). If the setting can't be saved, the step isn't taken. It is offered only where a setting
  could have allowed the step: one repository, the developer's own pull request, saved reviewers the call named, never a merge. The repository moves to a workflow
  with that switch, an existing one when it fits; a new one keeps the repositories it was said in (`answered`), and the next Always there changes that same one.
- **Settings that let agents do more** (`set_pr_workflow`, `use_host_settings`) take the same press when an agent
  changes them. The card (`server/workflow-gains.ts`) has a short title: up to three steps by name, or "Let agents
  handle and merge your pull requests in your own repositories?", merging always by name. Its text lists the steps
  once for all places that get the same, with repositories as a count and a few names, and then what else changes. The
  whole list of places stays in what the press is held to. An Assistant's card keeps its own sentence while that fits and
  takes this text when it doesn't. The press says that it stays until they change it in Settings, not "Only this, once", and nothing the title and the list say already.
- **A press on a setting's card changes its own part** (invariant `a-press-changes-its-own-part`, `ownPart` in
  `server/workflow-words.ts`; the Assistant's cards too). Two cards about one repository can be open at once, so what the
  other one changed doesn't stop this one:
  - A card about one repository's own fields goes by the fields that would have changed when it was made, each from what
    to what. A field that still has its old value is written, one that has the new value already counts as done. With a
    third value anywhere nothing is written: a press is never half of what its card said.
  - What the save would write now has to be exactly that, in no other place, and agents may never do more afterwards than
    the card said (`lets`, kept with it): No review can bring a step that was set to ask first then, "as the rule says"
    can mean something else, and the saved merge queue tells which label merges, so it and who may change labels are
    looked at together.
  - A workflow by its name, the rule, `define`, `edit` and `delete` show all a workflow holds, so all of it has to be as it was.
  - The save compares inside its own write (`shown`), so two presses at the same moment are safe too.
  - Otherwise one new card takes its place and says what changed. When the same press fails again for the same reason, it
    isn't offered once more and the card points to Settings.
  - The same change asked for in other words is the same step (`sameStep`, by what the card changes to what), so it gets no
    second card, and Not now on it holds.
- **The agent** gets its answer at once: it ran, or which card asks. A step in a shell command passes the same gate,
  right below.

Tests: `tests/pr-steps-gate.test.ts`, `tests/setting-press-own-part.test.ts`, `tests/pr-steps-words.test.ts`, `tests/pr-step-settings.test.ts`, `tests/pr-step-switches.test.ts`,
`tests/reply-tick.test.ts`, `tests/only-their-message-counts.test.ts`, `tests/a-card-is-sent-as-it-can-be-pressed.test.ts`; the card pressed in the
real app: `npm run shots -- --only step-card`, a setting's card: `--only step-setting`, "Always" there: `--only pr-steps`.

### Answers on review comments

An agent fixes, pushes and calls `pr_reply` and `pr_resolve`. Whether that goes out at once is decided there, so the agent's
instructions say the same whatever the setting (invariant `answers-wait-on-one-card`):

| What holds | What happens |
|---|---|
| Review comments is Fix only or Off | refused, no card |
| The developer picked that agents reply (`steps.reply: "agent"`) | sent |
| The developer's own message asks for it ("answer the comments") | sent: each thread once, and none that somebody wrote in since. "Fix the comments" isn't it. What counts is when they pressed Send, not when the message arrived; where only the arrival is known, it is kept for the card |
| Else, also where nobody picked | kept for the card |

- **Kept** (`PrAnswers`, `server/pr-answers.ts`, in `pr-answers.json`): the thread, the whole text, whether it resolves the
  thread, and the comment it answers. An agent that read the thread before its newest comment is sent back to read it. Only
  for the developer's own pull requests in a workspace Follow-up follows.
- **The card** comes when the agent's turn ends, or ten minutes after its last answer. One per pull request, with every
  answer whole, its file and line and the comment it answers: **Send them** or **Not now**. What doesn't fit (4,000
  characters) comes on the next card after either press ("10 of 14 answers"); one answer that is too long by itself is
  refused, to be made shorter. Its row and every message about it say for which pull request and how many. Another answer, or a changed one, makes a new card, and the old one sends nothing.
- **The press** reads all its threads again in one request (`PrInbox.threadTails`) and sends those that still fit, the reply
  first and then the resolve. Not sent: a thread that is resolved or gone, one somebody wrote in since (the developer
  too), an answer the agent changed after the press,
  and all of them when the pull request is closed or the threads can't be read. The next card says how many, which and why. After
  any error the thread is read for the text first. "Not sent" is said only when it isn't there and GitHub refused it
  (`posted: false`, `PrInbox.threadAct`); after a timeout or "something went wrong" the card says that nobody knows, and
  the answer is never sent again by itself. From two minutes after the press the agent may prepare another for that thread,
  and the thread, read then, says whether the first one went.
- **Each goes out once** (invariant `an-answer-goes-out-once`): one queue in `PrAnswers` sends for the press and for the
  tool, one after another (`send`, `direct`), and reads the thread right before each post, since a worker that is being
  replaced may still be sending. Its very text there already as the newest comment: nothing is posted, the agent hears that
  and goes on to the resolve. A `pr_reply` or `pr_resolve` goes by the thread as its dry run showed it (`newest`): when somebody wrote
  since, or another answer went out there, nothing is sent and the agent reads again. Follow-up's own answer in between doesn't stop a
  resolve. A read that fails posts nothing. An answer an agent writes with `gh`, where the setting allows it, doesn't pass here.
- **Agents may answer by now**: once the developer turns that on, the answers that wait go out by themselves, those that
  still fit their thread, and the card closes. Never the Assistant's, nor those of a card they pressed, turned down or dismissed.
  The setting is read again right before each answer, an agent's own too: turned off meanwhile, the rest waits for a press.
  A workspace that is archived sends nothing by itself.
- **Not now**, or Dismiss: the texts are deleted, and the thread isn't asked about again until somebody writes in it or edits
  its newest comment. Dismiss keeps them for one minute, so Undo brings the card back whole, also when the comment was edited meanwhile and a newer answer stands beside it; after that Undo says that they
  are gone. Words or a picture added to the press send nothing: the agent reads them and prepares its answers again.
- **No repair, and not finished** (invariant `a-prepared-answer-is-no-repair`): a thread whose answer waits or was turned
  down is no repair for the agent until somebody writes in it (`held`, `shared/pr-ownership.ts`). The pull request still
  counts it as open, and its row says "its answers wait for you". It hides no changes that another
  reviewer asked for; when nobody knows who asked, only answers on every open thread do.
- **The Assistant** needs the developer's word for its very text, whatever the setting
  ([ai-roles.md](ai-roles.md#the-assistant-beta)). Without it, its answer waits on the same card when the pull request is the
  developer's own; on anybody else's the card only opens it.
- **Answered another way meanwhile**, on their word or by the setting: the kept answer goes, also one nobody knows the fate
  of, and the card with it.
- **GitLab**: Follow-up has no tool that replies on a merge request, so there is no card. The agent leaves the discussions
  alone and puts its answers in its last message, unless the developer picked that agents reply.

Tests: `tests/answers-wait-on-one-card.test.ts`, `tests/review-comments.test.ts`.

### The shell

An agent's `gh`, `gt`, `glab` or `hub` command, or a call of GitHub's API with `curl`, is read right before it runs. A
step in it passes the same gate, with the same settings, words and cards.

- **The hook.** `server/pr-guard.sh`, a Claude Code and Codex hook before every shell command, looks only for those
  words, and without one the command goes on at once. Otherwise `server/pr-guard-hook.mjs` asks the worker over a socket
  (`server/pr-guard-socket.ts`). Neither holds a rule.
- **What it reads.** `shared/pr-shell.ts` finds the steps in the text: through quotes, loops over plain numbers,
  variables, functions, `$(...)`, `bash -c`, and heredocs with the commands the shell runs in them. `server/pr-shell-guard.ts`
  finds the repository and the pull request (its number, or the branch's; a branch of somebody's fork, `owner:branch`, is
  asked of GitHub), and asks `StepGate`. Several steps in one command: one that may not run stops the whole command, the
  answer names it, and nobody's word is used up. Every address of a `curl` command is checked, also behind `--next`.
- **An answer on a review comment** goes out from the shell only where the developer picked that agents reply, on their own
  pull request. Any other is sent to `pr_reply` and `pr_resolve`, which send it on the developer's word or keep it for
  [the card](#answers-on-review-comments).
- **Which repository.** For `gh` it is the one the command names (`-R`, `GH_REPO`), else the one gh takes in that folder: the
  remote picked with `gh repo set-default`, and without a pick the first of `upstream`, `github`, `origin` and the rest. For
  `gt` and `glab` it is `origin`'s. A GitLab host in `-R` is kept.
- **In order.** What stands before a step counts: `git switch other && gh pr merge` is about `other`, and
  `gh pr checkout 12 && gh pr merge` about #12. After a command that leaves the folder on a branch the text doesn't say (`gt down`,
  `git switch -`, `git worktree add`), and where a variable may have another value by then (`read`, a loop, behind `&&`), it is
  one of those that can't be told. A variable that only some branches of an `if` set is one too. A `cd` ends with its brackets,
  and `cd "$(git rev-parse --show-toplevel)"` goes to the top of the checkout, which the worker asks git for.
- **Graphite takes the stack along.** `gt merge` merges every pull request from trunk up to this branch, and `--merge-when-ready`, `--reviewers`,
  `--rerequest-review` and `--comment` of `gt submit` go to every one it submits, with `--stack` the ones above too. So the
  card names them all, and a word for one of them isn't enough. Which ones comes from Graphite's own file in the repository
  (`.graphite_metadata.db`, only read; an older one's `refs/branch-metadata`). A stack that can't be read, or a branch
  in it without a pull request to be found, stops the command.
- **What it doesn't see: a step inside a script, a program or a file the command starts.** It is a help against a step
  taken by mistake, not a lock.
- **Free**, as with the tools: opening a draft, `gt submit` without `--publish`, stopping a merge, and an update of an own
  pull request. `gt submit` without `--publish` opens drafts when an agent runs
  it: Graphite asks a person, and has no setting that makes new ones ready. Opening one that is ready for review is stopped with the way to do it: open a draft, then `pr_batch`.
- **Can't tell which one.** A number, a repository, a label or a name in a variable that the text doesn't fill: the
  command stops, and the agent is asked to write it out: what the workflow allows is for the developer's own pull requests. Whether a number
  is an issue's or a pull request's couldn't be read just now: the command stops, and says to run it again. A comment that is
  changed or deleted by its own id (`pulls/comments/<id>`) can't be told either, however it is written, so the agent leaves it and tells the developer which one.
- **Can't be read.** A command over 70,000 characters without its heredocs, one with commands nested deeper than four, and one
  with more than 200 steps stop when one of the programs is in the part that wasn't read. So do one whose deciding word is in a
  variable (`gh pr $DO 12`), one with a word that can't be read beside a merge's address or `--disable-auto`, and an API call that
  changes a pull request with a body from a file. The answer says how to write it.
- **Allow once.** A comment, closing, reopening, a base branch the page wouldn't pick and an update of somebody else's
  pull request have no tool that can do them. Their card says **Allow once**: it covers that step, that pull request and the
  people or names it shows, for that agent, not the command's text. The agent then runs its command again. It is kept in
  `step-permissions.json` (`server/step-permissions.ts`, mode 0600) until it is used, 7 days at most, and then leaves the file.
  One press is one run: the same command again, also after one that failed, has a new card. A branch's name counts letter
  for letter. One tool call that is asked about twice (its own id says so) is one run. When one command waits on several
  cards (`Question.together`, `server/step-cards-together.ts`), a press says so: "Still waiting for Q3. Run your command
  again when that is allowed too." When one of them is refused, dismissed or closed, the agent hears that its command can't run
  whole; that is the one message a dismissed card sends, 10 seconds later so Undo comes first, once, and only to an agent that was told to wait.
  When a press comes to nothing, its new card takes its place in the command, and that of a card the agent got meanwhile by running the command again: one card for a step, with what is known about the press. A step the press did itself is left out. With **Always in this repository** the press saves the setting too. A command that is stopped for something else in it uses nothing up, and two at the
  same time never run on one permission. Their own words are never saved as a permission.
- **When nobody answers.** A command that takes no step always runs. One with a step runs unchecked when Follow-up isn't
  running or gives no first answer within three seconds; `pr-guard.log` says so, without the command. Once Follow-up
  said that the command takes a step, a missing answer stops it, and nothing is used up for it.
- **Turned off on this computer**, the checks step (Settings, and setup) says so in a "Shell commands aren't checked" row,
  with the fix that turns it on again (`toolsCheck`, `shared/onboarding.ts`).
- **Codex** runs the hook only after the developer approves it in `/hooks`, and skips it silently until then; setup says so. A
  provider without hooks is asked only by Follow-up's own tools.

Tests: `tests/a-word-passes-down.test.ts`, `tests/pr-shell.test.ts`, `tests/pr-shell-order.test.ts`, `tests/pr-shell-guard.test.ts`, `tests/pr-guard-hook.test.ts`, `tests/shell-guard-worker.test.ts`, `tests/pr-steps-gate.test.ts`, `tests/pr-steps-words.test.ts`, `tests/only-their-message-counts.test.ts`, `tests/a-card-is-sent-as-it-can-be-pressed.test.ts`. On real Claude Code sessions: `scripts/check-shell-guard.mjs`; the card pressed in the real app: `npm run shots -- --only step-card`.

## Who merges

`whoMerges(pr)` (`shared/pr-workflow.ts`) says who merges a PR, and only `developer` is ever asked:

- **maintainers:** the developer's GitHub permission in the PR's repository is below WRITE (READ or TRIAGE), so
  neither they nor their agent can merge it; a registry or upstream repository is the usual case. `Github.observe`
  reads `repository.viewerPermission` in the query it already makes (no extra request), in both workflows, and stores
  `snapshot.maintainersMerge`. Review mode and register_pr don't change it.
- **agent:** `agentMerges(pr)` ([review mode](#review-mode)).
- **developer:** everything else.

`developerMerges(pr)` gates every ask: Needs you's Merge and Add reviewers, the inbox's reviewers flag, held merges
and the "No reviewers" fragment. A merge by anyone but the developer is `quiet` (`prEndEvent`): it flags nobody, and
still wakes "until this PR merges" snoozes and merge-triggered tasks. When every open PR in a workspace waits on maintainers, its live line says so
(`maintainersWait`: "Waiting on <repo>'s maintainers"). The PR row reads "Waits on maintainers"; the PR
sheet shows `maintainersLine` ("Waits on <repo>'s maintainers. Your GitHub access there can't merge it.") instead of
Merge and the auto-merge switch, and a merge plan (`PrActions.prepare`, the agent's `merge` too) refuses with the same
line. `pr_workflow` reports `canMerge` per repository, from its newest fully read PR (null until one is read).
Invariant `a-pr-you-cant-merge-never-asks-you` (AGENTS.md 201), `tests/who-merges.test.ts`.

## Observing PRs

`server/github.ts` (`Github.observe`) reads tracked PRs with one aliased GraphQL query per repository per tick
(15 PRs per query): state, checks, review threads, merge state, the repository's merge settings, and each base
branch's ruleset checks (`Ref.rules`, ACTIVE rulesets only, the same set REST `rules/branches/<branch>` returns).
A partial response fails only the PRs its errors point at. REST `rules/branches` is a fallback for a branch whose
rules didn't come back whole, cached 10 minutes. `server/graphite.ts` adds Graphite's status, only in Graphite
repositories. GitHub repositories make no Graphite calls.

**No process per read.** Polling talks HTTPS in-process (`server/github-api.ts`, `httpApi`). Each owner's token is
resolved once, like the developer's gh wrapper: an explicit `GH_TOKEN`/`GITHUB_TOKEN`, else the account
`~/.config/gh/account-map` names for the owner (`gh auth token --user`, run on the real gh with a dead
`DBUS_SESSION_BUS_ADDRESS` so no keyring daemon leaks), and it's resolved again after a 401. Writes (merge, retarget,
reviewers) still run `gh`, with the token gh gives for that account at that moment (`tokenFor`), or nothing is sent. `FOLLOW_UP_GITHUB_API` points the client at a fake for harness runs.

**Several accounts signed in, and no map line for the owner** (invariant 394): never gh's active account. They have a
fixed order, the login equal to the owner first, then by name; [added ones](#another-account) always last.
- A read uses the account kept for its repository (at most `KEPT_MAX`). A repository not read yet starts with the
  account last found for its owner, then goes through the others in order; the first that can see it is kept. Queries over several
  repositories of an owner are one per account (`groups`), and a repository that came back empty is asked by itself next.
- A write goes out as the first account in order that can see the repository (`settle`). When the reads found a later
  one, the ones before it are asked first (`repos/<owner>/<name>`, at most every `PIN_REPROBE_MS`); the answer is kept for the
  reads too. If GitHub doesn't say, a repository settled before keeps its account and the next write asks again; for any
  other nothing is sent and the error says so. A write is never tried again as another account.
  Seeing is all that is asked: on a public repository the first account writes, also when only a later one may merge.

Every worker read shares that one client (`githubApi()`): PR polling, the deploy probe's ancestry compare
(`server/deployments.ts`), Summary's PR read (`server/about.ts`), reviewer suggestions (`server/reviewer-config.ts`)
and the Pull requests page's search, which the ranker's review requests share (`server/pr-inbox.ts`, `graphqlAs` once
per logged-in account, invariant 373; the account list comes from `gh auth status` once an hour). 2026-11-12: the rc.3 live check still saw ~50 `gh api …/compare/…`
spawns after a start or a deploy; `tests/worker-reads-github-in-process.test.ts` (invariant
`worker-reads-github-in-process`) runs every read path with its default wiring and fails if one spawns gh, and scans
`server/` for new gh spawns that aren't writes or token lookups. The setup flow's readiness check still runs
`gh api user` on demand: it checks gh itself. `FOLLOW_UP_DEPLOY_REGISTRY` points the deploy probe's registry reads
at a fake (`scripts/poll-cost.mjs --deploy-merged`).

**Change-first reads** (`server/github.ts`, `shared/poll.ts`; invariant `github-reads-scale-with-change`). A full
read costs about one GraphQL point per PR (15 PRs = 16 points), from the developer's 5000-point hourly budget that
every agent, gt and other plugins share. So a due PR that was read in full before is first *probed*: one query per
owner and account for all its due PRs, across repositories, asking only scalars (`updatedAt`, head, state, base, draft,
mergeability, review decision, merge queue, auto-merge), unresolved thread ids and check counts by state
(`checkRunCountsByState`, `statusContextCountsByState`). That is about three requests per PR, so 100 PRs cost 3
points (measured with `rateLimit(dryRun:true)`). The full read runs only for PRs whose probe moved something it
decides on (`probeVerdict`): anything outside checks, a change in failures, checks starting or all finishing. Running
checks whose counts moved otherwise wait `RUNNING_FULL_MS` (5 min; a required check passing moves
`mergeStateStatus`, which reads at once). A probe that finds nothing new refreshes the observation's `observedAt`, so
the completion gate's freshness holds. Every open PR still gets a full read `SAFETY_READ_MS` (30 min) after its last,
for what a probe can't see (a reviewer request, branch protection, a stack parent). The developer's Refresh, opening a
panel and foreground reads (agent tools, PR actions, Done) always read in full, and a PR whose threads run past one
page, or a host without these fields, stays on full reads. A probe that fails falls back to full reads; one that hits
the limit stops that account's reads for the tick. 2026-11-19 live: 100 open PRs cost 4300-6400 points an hour re-read
in full, plus ~2000 per pushed 60-PR stack, and the budget ran out in five hours that day; the same mix in the
harness now costs ~370-550 an hour, and a pushed 60-PR stack ~320 (3400 before; `tests/github-change-first.test.ts`).
Following a workspace reads its own PRs fresh and the rest with the usual backoff (before, every tracked PR fresh).

**Backoff** (`shared/poll.ts`). Only PRs that are due go into a tick's probes and reads.
The engine ticks every 15 s. On a timer tick a PR is due when it's moving (every 30 s when only checks are running), its workspace is busy, the developer
refreshed or opened its workspace, or its interval passed: 60 s for settled open PRs (merged and closed are final, below;
deploy state is probed separately every tick). Otherwise its last observation stands in.
Moving means: not read yet, an error, an incomplete read, a check actually running (finishing checks don't bump a
PR's `updatedAt`; a required check that never reported isn't running), a merge queue, merge when ready on, unknown
mergeability, or a content change in the last 5 minutes. The developer's Refresh reads fresh. A turn end, an action or an agent tool nudges only its own workspace
(`engine.nudge`): that workspace's PRs, with the same backoff, and nudges within 2 s share one read (invariant
`a-turn-end-never-reads-other-workspaces-prs`; until 2026-11-12 each one re-read every tracked PR fresh). A settled open PR's change shows within 75 s, inside the completion gate's 120 s
freshness; the `poll-backoff-never-hides-a-moving-pr` invariant holds both. Opening a workspace's panel refreshes it.

**A PR is read whole, or it backs off** (`an-unread-pr-never-spins`). GitHub serves an open PR's checks and review threads
100 at a time, so `Github.readRest` follows both lists to their end: one query a page for every PR with more, about a
point each. Pages of two different heads are never mixed. A PR with more than 100 threads is still probed, and read
whole every 5 minutes for a thread resolved past the probe's page (`Fingerprint.partial`). Merged and closed PRs are
final whatever their read was missing. A read that fails or stays incomplete, on GitHub or GitLab, is retried on the
next tick, then after twice as long each time up to 5 minutes (`unreadPace`), in a busy workspace too; a Refresh and an
agent's new wait read at once, and a rate limit isn't a failed read. Guarded by `tests/unread-prs.test.ts`.

**Waited-for PRs.** A PR an agent waits on for its checks (`tell_me_when`) is due once after its wait began, then at the
running-checks cadence even when it looks settled, inside the reserve; the agent hears from these reads, never from one
of its own. A wait only for its approval, merge or deploy makes it due once and changes nothing after that; one no workspace follows is
read for the wait alone, at most every 2 minutes ([wait-for-checks.md](wait-for-checks.md)).

**Long-running checks.** Checks still running 10 minutes after a PR's last change (or since Follow-up first saw it)
are read every 2 minutes instead of 30 s (invariant `long-running-checks-read-every-2-min`; 2026-11-12, 25 stacked
PRs with checks running for hours cost ~3000 GraphQL points an hour).

**A full read never bursts** (`a-full-read-never-bursts`). A Refresh (opening a workspace sends one) doesn't read
merged PRs: merged is final (below). Hot, watched and open PRs are read in full at once, whatever the cost, so what the
developer looks at is current. Every other full read (a never-read PR, a reopened one), whatever asked for it, fits in
what's left of `FULL_READ_SHARE` (5 %) of the account's limit in any `FULL_READ_WINDOW_MS` (5 minutes), the open
PRs' reads included, never-read first. The rest keep their last answer, without an error, and the ones asked for
fresh are kept as owed (`Github.owed`, up to `OWED_MAX_MS`) and read on the next ticks. The cost per PR comes from each
answer's `rateLimit.cost` (`FULL_READ_POINTS_PER_PR` until the first one). 2026-12-16 live: opening one workspace that
tracked hundreds of PRs, most of them merged, read all of them at once, close to half a counter in two minutes,
several times a day, and one of GitHub's counters for the account ran out.

**Budget.** Each query asks for `rateLimit { cost remaining resetAt limit }`. PR statistics feed the same per-owner budget (`Github.noteRateLimit`, `Github.noteLimited`) and stop already under 40 % (invariant 67, [pr-stats.md](pr-stats.md)). Under 40 % of the limit (2000 of 5000),
settled PRs wait 5 minutes and only in repositories with something moving. Under 20 % (the reserve, 1000), Follow-up's
background reads stop until the reset, so agents, gt and other plugins keep the rest (2026-11-19 live: Follow-up read
the account down to 100 left and agents' `gh` calls failed first); the developer's Refresh and foreground reads (agent
tools) still read their own workspace. The workspace then carries `githubWait` (`{ until }`, from `Github.waitUntil`,
set by the engine's pass), its Pull requests card says "GitHub limit low · updates again at <time>" and that its
statuses may be behind (`githubWaitLine`, `shared/presentation.ts`; renders in [github-wait](https://github.com/tomgrin10/paseo-follow-up/tree/b52c3434dfd5d9addcb54ed5b5b7b237a56fc4c7/docs/evidence/github-wait), `scripts/screenshots.mjs --only panel --github-wait-review`), and `workspace_status` returns it as `githubWait`. Under 100, or when GitHub
answers with a rate limit (GraphQL's `RATE_LIMIT` or `RATE_LIMITED` error, or a 403/429 with `retry-after` or no
remaining budget), nothing is read until the reset (10 minutes when GitHub doesn't say) and the last observations
stand in instead of errors.
- **Per token.** The in-process client (`server/github-api.ts`) rests a token whose budget is spent: no request goes
  out on it until the reset, whichever owner asks (one account's token serves many owners). At most 4 requests are in
  flight per token. Every failed read is logged (`[follow-up] GitHub read failed: <repo> HTTP <status>: …`).
- **Never blanks a known PR.** Any failed read (a limit, a timeout, a 5xx) keeps each PR's last known status: the last
  observation, else the stored snapshot (after a restart nothing is in memory). Only a PR never read says why it has
  none (invariant `a-github-limit-never-blanks-a-known-pr`, `tests/github-rate-limit.test.ts`). A PR GitHub answers it
  can't find keeps that error beside its last status until a read works, between tries too. 2026-11-12: the
  account's GraphQL budget ran out, GitHub answered `RATE_LIMIT`, and every PR on it showed Unknown.
- **Merged (and closed) is final.** A merged or closed PR with a known status isn't read again, not even on a cold start (closed joined merged on 2026-11-19: closed PRs were re-read every minute forever), and not
  on a Refresh either (2026-12-16, `a-full-read-never-bursts`): its deploy status comes from the deploy check, not from this read. A
  closed one can be reopened, so the developer's Refresh of its workspace checks its state in the probe and reads it in
  full only when it's open again. A stored error doesn't change that: the skip reports no error, and
  parsing the state (load included) drops an error from a merged PR with a complete snapshot (`prSchema`), so an
  install heals without a Refresh. The developer's Refresh of a dormant workspace reads that workspace's PRs (only its PRs:
  no agent observation, repairs or sends); before 2.0.1-beta.2 it read nothing there.
- **A complete snapshot shows its own status.** Every surface reads a PR's status from its last complete snapshot
  (`statusKnown`, `shared/model.ts`); a failed read after it only turns the PR sheet's Checked line into "Last checked
  <age>" (`staleHint`, `shared/presentation.ts`). "Status unavailable" (Unknown in rows) means no complete read yet.
  2026-11-12, live 2.0.1-beta.1: 13 merged PRs kept an error from beta.0's limit failures and read Unknown for good
  (`tests/stale-pr-error.test.ts`). Gates that act on a PR (merge, reviewers, repairs) still want a fresh read.
Cost per tick is pinned by `tests/github-poll-cost.test.ts`; `scripts/poll-cost.mjs` measures it in a harness
(`--deploy-merged K` adds K merged PRs in the deployment repository, with a fake fleet and registry; `warmup` reports
the cold start's spawns and compares).

## PR actions (merge, merge when ready, reviewers)

`server/pr-actions.ts` (`PrActions`, with shared types in `shared/pr-actions.ts`):

- **Merge flow.** `follow.prepare-pr-action` builds a plan, re-checking the stack and blockers.
  `follow.confirm-pr-action` runs it (target or downstack), and `follow.check-pr-action` polls progress.
  The bottom PR must sit on the branch the stack lands on (`landingBranch`, invariant 419): the default branch, or any
  branch no open PR has as its head (an integration branch such as `dev`; GitHub's read records it as `baseIsPr`).
  Children are retargeted to that branch as their parents merge, and Graphite gets it as the trunk. Once parents
  have merged, the branch is the one the stack's bottom tracked PR landed on (`stackLanding`), never a merged parent's
  old branch; a confirm refuses when its reads disagree on it.
- **A merged PR's branch is never a landing branch** (invariant 1014, `a-pr-never-merges-into-a-merged-branch`). A
  parent that merged while its branch stayed leaves its child based on a dead branch no open PR owns, which used to
  read as an integration branch. `mergedBase` (`shared/pr-actions.ts`) is the one rule: no open PR owns the base, and
  a merged PR had it as head with the branch's tip still that PR's merged head (`baseRef { target { oid } }` and
  `mergedPrs`, `MERGED_BASE_FIELDS`, inside the requests GitHub's full read and the Pull requests page already make).
  A `dev` that once merged through a PR has moved on since, so it stays a landing branch. Such a PR's snapshot and page
  row carry `baseMerged` (`{ number, into }`): `landingBranch` returns null, `mergeBlockers` says "Base #12 merged:
  retarget to main" first (`baseMergedLine`), so the workspace merge, the page's merge (`inboxAct`), `pr_batch` and every
  agent merge refuse with that reason: an agent has no button, so it says what to do. The page says what happened,
  "Base #12 merged" (`baseMergedStatus`), on the row, the pane head, the merge fact and the stack rail's pill, and the
  Retarget button beside it says what to do (2026-12-17 review: the status never repeats the button). It offers Retarget
  (row button, pane, rail header, row menu; `pr_batch` `retarget`) in place of Merge: `gh pr edit --base <into>`
  through `Github.retarget`, the write that retargets a child after its parent merges. Its Undo (`unretarget`) moves it back to the branch it left, which the worker
  keeps with its own write for `WRITE_KEEP_MS`. GitLab merge requests aren't read this way yet.
- **Add reviewers is one click** (`a-click-on-add-reviewers-asks`, `a-clicked-row-holds-its-place`). A Needs-you row
  "Add reviewers to #240: Ravi and Mina", Catch up's card and a brief's Add reviewers move ask exactly the people the
  row names at once (`follow.request-reviewers` with no `reviewers`: the saved list, minus the author), through
  `useReviewerButtons` (`client/reviewers-button.tsx`). `reviewersScope` (`shared/reviewers-click.ts`) reads the same
  list as the row's title; it is null only when nobody is set (or only the author), and only then the button opens the
  PR sheet's picker ("Add reviewers…"). Each PR keeps its own pending and outcome (no shared busy lock), so a run of
  clicks down the list all go out; the button reads "Requesting…", then "Requested" (`reviewersWords`), and a refusal
  keeps "Add reviewers" with why under it. A clicked row holds its place after the next read drops it
  (`keepInPlace`, `shared/keep-in-place.ts`), so the rows under it never move up under the cursor. Agents keep
  `add_reviewers`' dry run, then confirm.
- **Merging.** Graphite repositories merge through saved Graphite CLI auth. Elsewhere, `gh pr merge`, with GitHub
  auto-merge for "When ready".
- **One click** (`a-click-on-merge-merges`). Every Merge button (Needs you, the pill, Home, a brief, the PR card)
  goes through `useMergeButtons` (`client/merge-button.tsx`). `mergeScope` (`shared/merge-click.ts`) names what the
  click merges when the button draws: the PR and its unmerged downstack (`downstack`), "Merge #N", "Merge N PRs" or
  "Add #N to merge queue". `mergeClick` prepares, and confirms the plan at once only when `planBlockers` finds none:
  no plan or row blocker, the same PRs, the same heads the button showed. Otherwise nothing merges and the row says
  why. `mergeScope` is null only when `downstack` throws (a parent cycle, a PR outside the inventory); that button
  opens the PR sheet's confirm instead. Merge is offered only when every PR it would merge can merge, and once per stack: on the highest ready PR, whose
  button names the PRs under it (a lower PR's own merge stays in its PR sheet). An approved PR
  held by one under it isn't an ask (that PR is the agent's repair) but never goes quiet: `heldMerges`
  (`shared/attention.ts`) puts "#143 approved · waits on #142 (checks failed)" in the panel's Pull requests card and
  Home's detail pane (`HeldMerges`, `client/merge-button.tsx`), both numbers linked.
  After a click the button, the toast and Activity read one outcome (`mergeWords`, `shared/merge-click.ts`): Merged
  only when GitHub merged, Queued, or Merge requested (Graphite). A GitHub merge also marks its PRs merged in the
  store at once, so the header, rows and progress agree before the next PR read confirms it. The same write re-derives
  the queued message (`Engine.settleTasks`), so a repair for a PR that just merged leaves Tasks and Needs you too. On
  the client, the merge's fresh read reaches every live store before the toast (`readWorkspace`, `acceptWorkspace`,
  `client/live-copies.ts`), so Home and the pill drop the row with the panel; a store keeps the newer copy by updatedAt
  (`a-merge-outcome-reads-the-same-everywhere`, `tests/pr-workflow.test.ts`).
- **Merged stays merged** (`merged-stays-merged`, `tests/merged-stays-merged.test.ts`). Every read of a PR's status goes
  through `recordSnapshot` (`server/deployment-anchor.ts`): a read asked before the one on record, or one that says a
  merged PR is open, changes nothing (`supersedes`). A merge marks its PRs in every workspace that tracks them
  (`PrActions.markMerged`), the ones a stack merged before it stopped too. The Pull requests page keeps every merge it
  knows (`PrInbox.merged`) over a lagging search and in its saved copy, and takes a tracked workspace's merges without a
  search (`mergedAt`). Merge on a PR that already merged says "#12 was already merged.", never a failure.
- **Agents** use `merge`, `enable_merge_when_ready` and `disable_merge_when_ready`, which plan and then confirm.
- **Interrupted sends.** A reload mid-send marks the action `uncertain`. Once every PR of an
  uncertain press has merged or closed there is nothing left to check: it settles by itself, on the pass that sees it and
  at start-up (`settleEndedPresses` in `server/engine.ts`, `a-press-ends-with-its-prs`).
- **An earlier action still unconfirmed** is re-checked against a fresh read before a new plan (`prepare`): one the
  read shows queued or merged settles and the click goes through; one still in doubt refuses with which and since when
  ("GitHub hasn't confirmed the merge sent 2m ago…", `server/pr-actions.ts`), as `pending` / `uncertain`, so the row shows
  Check, never a Retry that could only fail the same way.

### Merge queues

Invariant 829 (`shared/merge-queue.ts`). A repository's queue is resolved once per read (`resolveQueue`) and carried on
every snapshot and Pull requests page row as `queue` {kind `none` | `github` | `graphite` | `label` | `other`, label, check, from}:

| Source | How it's read | Reliability |
| --- | --- | --- |
| The developer's override | `pr-workflow.json` `repos[key].mergeQueue`, Settings → Pull requests → How they ship, `set_pr_workflow` `mergeQueue` | decides |
| GitHub's merge queue | `repository.mergeQueue { id }` in the PR read (no extra request) | reliable |
| A label queue | the rule on main and the PRs that landed there ([label queues](#label-queues)) | certain, or `other`: Merge isn't offered |
| Graphite's queue | a label among `repository.labels(query: "queue")` that Graphite's description names, else one named like `merge-queue`; only for a repository that ships through Graphite | heuristic: Graphite has no public API for its queue settings |
| Nothing found | today's Merge | fallback |

- **Joining.** Graphite: the queue label on the stack's top PR (`Github.queueLabel`, `POST …/issues/N/labels`;
  Graphite labels the PRs below it, queues them as one, and turns on merge when ready for a PR not ready yet). GitHub:
  `gh pr merge` without a method (the queue) for the workspace's Merge, `enqueuePullRequest` for Fast-track
  (`jump: true`, one PR, GitHub decides who may). The merge's outcome is `merge: "queued"`: "Added to merge queue".
- **Where a PR stands** (`queueState`), from the fields the PR read already asks for: GitHub's `mergeQueueEntry
  { position state }` ("Queued, 3rd"; `LOCKED` or first and running: "Merging"), the PR's labels for Graphite
  ("Queued"; `REBASING` in Graphite's mergeability: "Merging"), and the latest `AddedToMergeQueueEvent`,
  `RemovedFromMergeQueueEvent { reason }`, and queue-label `LabeledEvent` / `UnlabeledEvent` (a Bot taking Graphite's
  label off is a removal). A removal shows for `REMOVED_SHOWN_MS` (3 days) as "Removed from queue: <reason>".
  The row status, the pane head, the hover preview and Needs you cards all read it (`queueWords`).
- **Leaving.** Remove from merge queue (`pr_dequeue`, `pr_batch` `dequeue`): Graphite's label taken off, or GitHub's
  `dequeuePullRequest`. Fast-track (`pr_fast_track`, `pr_batch` `fast_track`) on GitHub and on a label queue whose fast label is set; on Graphite the menu item opens
  the PR on Graphite (`pr_fast_track_graphite`), whose queue dialog is the only place it fast-tracks.
- **One route** (`mergeRoute`, `server/pr-actions.ts`): the queue's label (Graphite's, or a label queue's), else the forge, which is also how GitHub's
  queue is entered whatever the shipping workflow, else Graphite's merge. The button, the plan, the dispatch, the
  pending line and the check that settles an unconfirmed merge all read it. A queued read settles one in either
  workflow and says "Added to merge queue". GitHub's queue takes a stack's base first, so its button names that PR.
- **No queue can't turn off GitHub's.** GitHub enforces its own queue (`gh pr merge` enqueues), so a saved No queue on
  such a repository resolves to GitHub's (`resolveQueue`), and a queued merge is never recorded as merged.
- **A changed setting shows at once.** Saving a repository's override re-resolves its PRs' stored snapshots from what
  their last read found (`requeue`) and makes their next read a full one (`Github.fullReadNext`), with no extra tick;
  the page resolves every row and pane by the setting at read time (`withQueues`).
- **Settings.** A repository's Merge queue line (what was found and from where, and the override) shows only where a
  queue was found or the developer set one (`RepoRow`, `client/shipping.tsx`). Elsewhere the repository's workflow
  menu ends with "Set merge queue…", which opens the line, so many repositories without a queue stay one row each.

### Label queues

Some repositories merge by a label: a person puts it on the top PR of a stack, an app tests the stack, lands it, and says
how it goes in one check. Main takes pushes from that app only, so GitHub calls every PR there blocked and any other merge
is refused. Invariants 1234 to 1234.3.

**How Follow-up knows** (`server/label-queues.ts`). The full PR read already carries the rules on main. When one of them
lets only named bypassers push (`UPDATE`), `LabelQueues.detect` makes one GraphQL read of the repository: who may bypass
the rule, its labels, its last 20 merged PRs and 20 open ones (2 points, path Branch rules). The page asks for it too, behind
the reply, for an approved PR GitHub blocks without saying why. `detectQueue` answers:

- **`label`** when nothing is left to guess: the app that owns main is known (the only one its rule lets push, or the bot
  that merged the newest PRs), it keeps one check on what it landed, it landed at least `SURE_STACKS` (5) stacks, and
  exactly one label, put on by people, covers every one of them, on the PR or on one above it in its stack. Its name or
  description must say it merges (`saysMerges`, read by `saysMerging` in `server/their-word.ts`, as a question's words are): one that is only always there ("reviewed") makes the answer `other`, with
  that label first in the list.
- **`other`** when an app owns main but the label isn't certain, which is what a repository that just switched reads as. The
  row says "Merges another way here" with **Set merge queue…**, and Settings lists the likely labels by what GitHub says of
  them. Follow-up never adds one of those by itself.
- **nothing new** when people or Graphite's app merge there, people who may bypass the rule on a PR included.

A sure answer is kept (`label-queues.json`) for a week (`SURE_MS`), an unsure one for a day, either until Settings' Check
again or until main's rule is gone. Read again, a sure one stays while its label is there and on most of the five newest
stacks. A label is looked up before it is added (`needLabel`, one REST read): GitHub makes one that is missing. The developer's setting always wins: `{ kind: "label", label, check?, needsYou?, fast?, every? }`:
`check` is the name of the queue's own check (left out, the check the repository itself shows is used, `needsCheck`),
`needsYou` the label it puts on a PR it can't land, `fast` the one that jumps its line. Those two come only from the
setting; Settings suggests labels whose words say so (`likelyOthers`).

- **Joining.** Add to merge queue puts the label on the top PR. Only a draft, a conflict, a failed check, requested changes
  or a merged base hold it (`joinBlockers`, `joinable`): the queue itself waits for running checks and a missing approval, so
  the button is on a waiting PR too, in Auto-merge's place, which does nothing there. The Needs-you ask still comes only
  when everything under the PR is approved and its required checks are done (`workflowReady`).
- **In the queue.** The label on the PR, or on one above it (`queueAbove`, from `coveredBelow`), is what counts. The row, the
  stack and the pane print the check's title as the queue wrote it (`queueCheck`), linked to its page; nothing is read out of
  the words.
- **The queue's check is never one of the PR's checks** (`splitQueueCheck`): it may run for as long as the PR is queued.
  Checks counts, required checks, Ready to merge and `wait_for_checks` all leave it out.
- **Its line stays current** (invariant 1239, `server/queue-reads.ts`). The cheap change check counts checks by state, so it
  never sees a new title on the queue's check, and the page's search runs once a minute. One more query reads every PR in a
  label queue at once, the tracked ones and the open page's together: state, head, base, labels and that one check by name
  (about 1 point per 30 PRs). It runs every 15 s while the page is open or an agent waits on one of them, every 30 s
  otherwise, never with nothing queued, and not while the account is under its reserve. A new line or label is laid over the
  last read (`withQueueRead`); a PR that landed, left or moved is read in full at once,
  and the open page searches again when its row has an older head or base. An engine pass waits on this read as little as the
  page does (`LOOK_WAIT_MS`), and a read asked before Follow-up's own label write ended is dropped.
- **Leaving.** Undo in the toast after a join, then Remove from merge queue on the row that has the label. A PR under it says
  which one that is. What the join said on those PRs goes with it, and a row that reads as queued shows the queue's line, not
  "Added to merge queue" (`outcomeOver`).
- **Landing starts nothing** (`landing`, `QUEUE_LANDING_MS`). The queue moves a PR's base onto main and rewrites its head
  seconds before GitHub shows it merged. For any PR in a queue, a new head or base stamps `queueMovedAt`: until it reads
  merged, or two minutes pass, no repair, restack or check verdict comes from it. A PR in a queue is never asked to restack.
- **When it needs a person** (invariant 1235). With `needsYou` set, that label on a queued PR (`queueStuck`) is the only sign
  Follow-up acts on: a title's words are shown, never understood, and waiting for an approval never sets it. The PR's agent
  gets one repair (`queue:<PR>` in `tasksFor`), in the queue's words with its next step, and is told to leave the labels
  alone. Until then, and for `QUEUE_RETRY_MS` (10 minutes) after its answer unless the label is put on again, the row stays
  in Merging (`queueFixing`). The queue's line moves by itself meanwhile, so it stays the same problem until the queue puts its label on again
  after the answer (`queueSameProblem`). The label still on after that, or back with the same line without its numbers (`queueProblem`), is one Needs-you
  item with Retry, and the row is in Returned to you, in red. With no agent on it the row is there at once.
- **The next step** (`server/queue-next.ts`) is the first plain line of the check's summary: one read per stuck PR and line
  (1 point, path PR status, quick checks), since a summary is too long to ask for with every check.
- **Every PR gets the label** (invariant 1243). Some queues take one PR at a time and know nothing of stacks. With `every`
  (Settings: Label goes on, Every PR) a join puts the label on each PR the click names, the lowest first, one request each;
  if one fails, the result says which got it. A PR is in the queue only by its own label (`coveredBelow` is empty), so each
  row has its own Remove, which takes the labelled PRs stacked on it along and counts them (`leavesWith`), and the join's
  Undo takes all of them out. Both go top first and try each PR once: one GitHub refuses stops none of the others. It is never detected: where the lower PRs of landed stacks had the label too, the answer is `other`.
- **Only its status** (invariant 1243.2). A queue joined by a comment or by the repository's own conditions is set as
  `{ kind: "other", check }`. A ready PR's row, its pane and the workspace show what that check says, with its link
  (`otherWords`), the check is never one of the PR's, and Merge, Auto-merge and Fast-track aren't offered. Follow-up never
  says such a PR is in the queue: only the queue's own words do. While that check runs (`lineMoves`), the PR rides the same
  narrow read as a label queue's, at the same ages, for its line alone; once the check ends, the PR is read in full once more.
- **Fast-track** puts `fast` on with the queue's label in one request, on the same PR, on a stack ready to merge or already
  queued. Undo and Remove take both off (`joinLabels`).
- **Agents** add either label only in a No review repository (`mayLabel`): it is the merge. `merge`, `enable_merge_when_ready`
  and `pr_batch` refuse it anywhere else, whatever `register_pr` said, on the plan and again where the label is added (`labelEnqueue`); the developer's own click is never held.

### Rerun failed checks

One action, built once (invariant 476): the PR sheet and reader (Home's pane, the side panel), Needs you's card about a
tracked PR with failing checks, and the Pull requests page (pane, row menu, batch bar) all offer **Rerun failed
checks**, by one rule (`rerunBlock`, `shared/rerun-checks.ts`) and through one server path (`PrActions.rerunChecks`).
Agents call `rerun_checks` (tracked PRs) or `pr_batch` `rerun_checks` (the page), each a dry run, then a confirm.

- **What it sends GitHub** (`Github.rerunFailed`): one read of the head commit's latest check runs, then
  `actions/runs/{id}/rerun-failed-jobs` once per failed GitHub Actions run (only its failed jobs run again) and
  `check-suites/{id}/rerequest` once per other app's failed suite. A failed commit status can't be rerun from GitHub's
  API; the result names it. All of it is counted under "Merges, reviews and other actions" at the caller's priority.
- **What it sends GitLab** (`Gitlab.retryPipeline`): one read of the merge request, then GitLab's retry of its head
  pipeline (`POST projects/:id/pipelines/:pipeline_id/retry`, through glab), which runs that pipeline's failed and
  canceled jobs again. It is pinned to the head Follow-up showed: after a push, or when the head has no pipeline (or
  only an older commit's), nothing is retried and the result says why. Both calls count against the GitLab host's own
  pace; while the host is rate-limited, no call goes out.
- **GitLab on the Pull requests page:** GitLab's list carries no pipeline, so a tracked merge request's row takes its
  failed jobs from its workspace's last read of it, on the same head only (no extra call). An untracked one shows no
  failed jobs there, so the page doesn't offer Rerun on it; its workspace sheet does once it's tracked.
- **Double clicks:** a click in flight is shared, and a second one at the same head within two minutes answers from
  the first without asking GitHub again. After a rerun, the button reads "Checks rerunning" until the PR's head or its
  failing checks change; the next read shows the checks running.
- **On Needs you's cards:** a card that names a PR (its facts, a move or a link) offers it for that PR only. A
  repair batch's "Send 1 repair", and a brief that states no ask of its own ("1 repair ready", kind `unknown`), offer
  it beside Send only while exactly one open PR in the workspace has failing checks (`onlyFailingPr`). Any other card
  that names no PR (an agent's action, decision or review ask, a permission, an error) never gets it: it is about
  something else (`cardChecksPr`, `shared/rerun-checks.ts`, status invariant `a-checks-action-names-its-own-pr`;
  2026-12-17, a card asking to renew a login showed Rerun failed checks). The status check asks it for open PRs and PRs
  not read yet, never for merged or closed ones.
- **Not offered:** a closed PR, one whose checks pass, a head Follow-up hasn't read, a repository the developer can't
  write to (the page knows from its read).
- **Add to repairs on the page:** the pane lists a tracked PR's failing optional checks (not required to merge) with
  Add to repairs beside each, the same `follow.control` write as the workspace sheet (invariant 222).

## The Pull requests page

Since 2.8 Follow-up has a page of its own for pull requests: screen `prs`, opened from its sidebar row ("Follow-up: Pull requests",
`enable_prs_sidebar_row`, switched in Settings → Display → Sidebar), Home's header icon, ⌘K "Follow-up: Pull requests" and agents'
`pr_inbox`. One switch turns it off (`prs`, Settings → Pull requests; invariant 242): then the row, the icon
and the ⌘K item go, ⌘K offers "Follow-up: PR stats" again and the worker reads nothing for it. It says "merge requests"
where every repository is GitLab's (`changeNoun`, `shared/forge.ts`).

- **What it lists.** Every open PR the developer authored, reviewed, is assigned or is asked to review (themselves or a team), plus
  their PRs merged in the last 24 hours, read with one GitHub search per signed-in account (`server/pr-inbox.ts`,
  `graphqlAs`). Not only tracked workspaces' PRs: a colleague's PR waiting on the developer's review is here too.
- **Every host on one page** (invariant 938). With Follow-up on two hosts or more, the page
  reads each online host's copy (`useHostCopies`, `client/settings-host.tsx`) and merges them in the client
  (`shared/prs-fleet.ts`, `client/prs-fleet.tsx`): one row per PR key, the row whose host tracks the PR in a workspace
  first, read marks the latest any host holds. A PR's actions (Send fix, Add to repairs, any batch) and its pane reads
  go to its owner, the host whose workspace tracks it, else the Assistant's host, whose sections the page shows; Open
  workspace opens another host's workspace there. Each merged row names its owner (`host`), so a cached or kept list
  knows it too. Read marks are written to every host. A batch split across hosts
  reads as one page batch. One host: no merge, the page calls its own copy as before.
- **Rows hold still under the pointer** (invariant 489). The page draws the worker's last list at once and the fresh
  search a moment later; while the pointer is over the list, that read changes no row's place (`shared/steady-rows.ts`,
  `client/steady-rows.ts`), and a quiet "N updates" pill over the list's top, or the pointer leaving, shows the new
  order. A press on a row that moved in the last 500 ms, or on another PR than the one under the pointer when the press
  began, does nothing and says so. Both windows are timed with `gestureNow()` (`client/gesture-clock.ts`, a monotonic
  clock), so a frozen or stepped wall clock never keeps a row "just moved"; the press's row is read by a DOM capture
  listener on the list's node (`pointerDownRef`), since react-native-web drops capture-phase handler props. A merge Graphite never confirmed reads "Merge not confirmed" with Check, never
  "failed" with Retry, until a read shows it merged.
- **The pane's width** (invariant 423). The pane opens at half the page and grows to the wide pane (its facts
  column) only while the list keeps 560 px for its titles and row facts (`prPaneFraction`, `shared/split.ts`): about
  560 px in a 1440 window, 800 in a 1920 one and 1120 in a 2560 one, the same however you got there, until you drag it.
- **Repository filter** (invariant 421). With PRs from two repositories or more, the header has a repository button
  ("All repositories" or the one picked, a folder and a chevron). A press opens a menu, All repositories first, then
  each repository with the current one checked; a pick narrows the list and closes the menu. The Stats view's
  repository picker is the same component (`RepoMenu`, `client/repo-menu.tsx`), without All.
  Past eight repositories the menu opens with a search field at its top, focused (invariant 866, `PickSearch` and
  `usePickList` in `client/pick-list.tsx`, the rules in `shared/pick-list.ts`): typing keeps the repositories whose
  name holds the words (owner or repository, any case), All repositories always first; the arrows move the highlight,
  Enter picks it, Escape clears the words and then closes. The rows scroll inside the menu, under the field. The pick
  is a kept view choice (invariant 500); the words are not kept. Dispatch's project and model lists (`Choices`) use
  the same field past eight.
- **One repository for both views** (invariant 428). List and Stats share the header's repository picker and one
  selected repository; Stats lists only the repositories with stats, and on desktop keeps the sections column, so the
  header stays put when you switch. The header's gear opens the view's own settings (invariant 427).
- **GitLab merge requests** (invariant 347). The GitLab merge requests the developer is on are listed beside them:
  authored, asked to review, assigned, merged in the last day, and the open ones they approved, read from each GitLab
  host of a repository Follow-up follows with a few `glab api` list reads (`listMine`, `server/gitlab.ts`, loaded on the
  first list). An archived project's open merge requests aren't listed, nor an archived GitHub repository's
  open PRs: both are read-only (invariant 1058, `NOT_ARCHIVED`). With GitLab and no GitHub sign-in the page is still offered, as "Merge requests". A GitLab row has
  Merge, Auto-merge, Add reviewers and Approve with Undo (through glab, invariant 409); draft or ready aren't built for
  GitLab yet, so those buttons are absent (`FORGE_ACTIONS`). Its pane shows the description from the list with the
  review box (invariant 410) and its uploaded images (invariant 411), without Conversation or Files,
  and its row leaves the checks and review slots blank (no dash) and draws no threads or line counts, which GitLab's
  list doesn't give.
- **Sections** (`shared/pr-inbox.ts`, invariant 326): Needs your review, Returned to you, Ready to merge, No reviewers,
  Waiting on others, Waiting on the author, Drafts, Merging and recently merged (folded), then All and up to 6 custom
  sections (`set_pr_sections`). Each section keeps its sort, fold and hide per host (`pr-sections.json`). The sections
  column names each by its short name (`SECTION_NAV`), which wraps instead of being cut; a press shows only that section.
  Needs your review holds someone else's PR only while it asks the developer's review (`needsYourReview`, invariant
  399): asked, not a draft, not reviewed since its last push, and its review requirement not met. Once GitHub says
  approved (or, with no requirement, someone else approved and no change request is open) it moves to Waiting on the
  author with "Approved by Dana" and no Approve at rest; the sidebar's count, `pr_inbox` and the review requests read
  the same rule. Its rows' time is how long each PR waits for the developer (`waitsSince`, invariant 1587): "waiting 3d", on
  hover and to a screen reader "Waiting for you 3 days · last commit 4 hours ago"; the other sections' rows count from
  the last push, review or comment. When several teams are asked, the wait counts from the request to the team the row
  names: GitHub's reply doesn't say which teams the developer is in. GitLab's list doesn't say when a review was asked, so its
  rows count as those do.
  The developer's own stack sits whole in its lowest open PR's section, a colleague's PR always in its own (Group by
  stack, below), head first and its base last (the order the pane's Stack rail
  and a stack card draw: bottom = next to merge), and each stacked row says its own state then the PR below it
  (`stackedWord`): "Ready · after #2220" in green only when it is approved, else "Needs review · after #2220" or
  "Checks failed · after #2220". A narrow row (pane open, phone) leaves out muted words that repeat its section, but
  keeps one that names the PR below it (`narrowWord`), so a stacked row in Ready to merge still says it needs review.
  GitHub gives a PR on another open PR's branch (`basePr`) no review decision, so `landed` gives it the one its stack
  lands on: when the stack's PR into that branch needs or got an approval, the ones above need one until somebody
  approved them, and read as blocked by it. With the branch's rule known they need its whole count (`needs`): one
  approval of two is not approved. The developer's own approval comes off that count as it is sent (`afterReview`), once. When that PR isn't in what was read and no rule is known, the review is `unknown`: a blank slot,
  "Waits on" the PR below it, and the Merge into that branch stays. Merge N stops at the first PR nobody approved.
  A tracked PR has the same answer in its snapshot (`stackReview`, set after each read by `Github.withStackReviews` from
  every PR known; both use `landedReview`, and one count of approvals, `server/pr-approvals.ts`), so Home, the panel, a merge plan, `list_prs` and an agent's wake wait for
  "A missing approval" on a stacked PR nobody approved. Unknown is never offered on Home nor ready in `list_prs`, and never refuses a merge.
  An open draft sits in Drafts only, before every other rule (`placed`, invariant 485), so a draft with changes asked,
  open threads or auto-merge, a colleague's draft the developer reviewed, or a draft stacked on a ready base never
  shows in another section; a stack whose base is a draft sits in Drafts whole. Ready for review is the author's, so a
  colleague's draft has no primary. A draft wears GitHub's draft glyph and a muted "Draft" wherever a PR shows: its
  row's second line, the pane's header, a PR link's hover preview and the PR chip on a workspace row (`prGlyph`,
  `DraftMark`).
  Each status icon (checks, review, merge) says what it is on hover, in its accessibility label and on a phone tap:
  its name, its state and the PR's counts (`statusTip`, invariant 485).
- **Rows.** The title takes the free width, and the page leaves out every column no row of a visible section fills
  (`pageColumns`: one template for the whole page, so each column sits at the same x in every section; a section with nothing in a column leaves it blank).
  One column header heads the page, held under the page header while the cards scroll, never one per card. A folded
  card shows five rows, and more where a desktop window has the height, the sections from the top first (`previews`). A list
  past `ROOMY_LIST` (2560) spends its width on real columns (`wideLayout`): each reviewer's first name beside their
  face (up to five, every name whole, then "+N"; when three don't fit, the row draws its faces alone: `namedReviewers`, `facesWidth`), and a Repository column when the page mixes repositories (the second line then leaves the repository out);
  and it keeps the action's column even when no row shows its action at rest, so a hovered row's button covers nothing. Its free room is shared so no single hole opens in a row (`shareRoom`): the title up to about 110 letters, then most of it to Reviewers and the same to each other column. These widths come from the list's width alone, so a filter or a refresh moves no column. The columns are Reviewers, Status, Changes (as wide as its longest count, `changesWidth`, so it stays on one line) and Updated, then the action; a stack's place (1/3) and the review threads ("2 open", `threadsShort`, counted as the pane's Conversation counts them; "3 resolved" once none is open) are sparse, so they ride on the row's meta line after its word, as on a phone. The second line names the author only on someone else's PR (`rowSubLine`: the developer's own PRs leave their name out, so the repository stays readable), and a narrow row (pane open, phone) keeps a short repository name before the number when the page mixes repositories ("web#318", `compactRef`). On a phone a title takes up to two lines. The Status column's three glyphs are checks, review and
  mergeable, each with its words (`statusGlyphs`) as its hover tip and in the row's accessibility label; the pane's
  Status block says the same words (`paneFacts`), less what the pane's head says and the checks its Checks block (or folded Checks line) says. A review decision is said once, with who (`reviewWords`: "Changes requested by Dana", "Approved by Dana and Rin", "Review required from Kai", or how many approvals it still lacks when the forge says: "1 approval needed: you or Dana", `approvalsLeft`; the developer is "you", never their own name: "Needs your review", "Approved by you", the same in `pr_inbox`'s status), never again as a merge "Blocked" or on the reviewers line, which lists only the rest (`reviewersBesideWords`). The pane's Reviewers block and folded line still give every reviewer their state in full (`reviewerStateWord`: "Approved", "Changes requested"), also whom Status names: beside the others' words, one without looks unfinished. Who is still awaited is a name alone on the folded line ("Rin approved · Dana"): "Dana requested" would say Dana asked. The merge state says only what is known (`mergeGlyph`, `mergeState`, `blockReason`): "Merge status unknown" when the forge hasn't worked it out or no state was read (`mergeUnknown`: a "blocked" row with no `blockedBy`, as every version of the worker sends it; nothing offers a merge; its own question-mark icon, `GLYPH_ICON`; a GitLab row from an older host lacks some reasons, and only its running pipeline can be told apart, `blockedByOf`), a spinner and "Checking merge status" in its place in the pane's head only while a read that brings that row is out (`rowReading`: the kept list's own read included, `keptReading`; not another host's nor another PR's own reread, `readingKeys`, and not the list's for a linked PR; a held press keeps its own line), "Behind main" for a branch behind its base, and for a real blocker its known reason (a review, a required check cancelled), else "Blocked, GitHub gives no reason": a failed or running check may be optional, so it is said as itself and never as the reason. The worker marks such a row `blockedBy: "Required checks or rules"`, which is read (`reviewBlocks`) but never shown on a GitHub row. A GitLab row reads the same `mergeState` as a workspace's snapshot, and a block with no words of its own (a status GitLab adds later) says "A GitLab merge check". On the developer's own open PR in Waiting on others, the row, the narrow row and the head all say "Behind main" (`behindOnly`), before running checks, a reviewer nobody requires and who may merge, unless a check failed or a review is required. Outside this rule, the row and the head may use different words on purpose, for example those in `ON_PURPOSE` (`tests/pr-merge-status.test.ts`): the row says how far the PR is, the head who acts or what the forge says. Not covered by it: other sections (so auto-merge, others' unresolved threads and drafts), stacks, merge queues, a merged base, conflicts, cancelled checks and change requests. A dot marks a PR updated since the developer last opened it
  (`pr-seen.json`, `follow.pr-seen`).
- **Actions** (invariant 327): a row's primary (Approve, Merge, Add reviewers, Auto-merge, Ready for review; Open opens
  it on GitHub), shown at rest on every size the same way (Approve, Merge, Add reviewers and Send fix; the others on
  hover on desktop, and on a phone, which has no hover, from the pane and the row menu), the pane's buttons, the stack's Merge stack and the batch bar for selected rows all run
  `follow.pr-batch`, which `pr_batch` runs too. The batch bar says what each action skips, each reason once after its
  PRs ("Auto-merge skips #318, #2215 (not yours)", `refusedLine`). A tracked PR goes through its workspace's PR actions; any other through
  `PrActions.inboxAct`, pinned to the head the row showed.
- **Add reviewers in one click** (invariant 395, `add-reviewers-is-one-click-everywhere`; `shared/reviewer-preset.ts`).
  Every row on No reviewers yet knows whom its click asks and says where they came from in its word ("Rin Quill, asked
  on #3095"): the repository's saved list (Settings → Pull requests → Reviewers), else the default list, else the people last asked on
  that repository, from the developer's newest other PR on the page with reviewers or Follow-up's own record of a
  request (`lastAskedFromHistory` over the workspaces' PR actions, plus the page's own requests), whichever is newer,
  at most `RECENT_MAX`, never the author or the developer. The worker's read carries the lists it asks from
  (`PrInboxView.reviewers`, `lastAsked`), so the page, `pr_inbox` (`addReviewers`: whom and why) and the batch read one
  answer (`reviewerPreset`). With nobody to suggest the button reads Pick reviewers… and opens the picker; the pane
  keeps Pick others… beside Add reviewers. Bulk: the batch bar offers Add reviewers N for the selected rows that name
  someone, and the No reviewers yet card's header Add reviewers to all N (`sectionAsks`); each PR asks its own people
  (`batchPlan` runs carry `reviewers`), a PR with nobody is refused ("nobody to suggest: pick reviewers"), and one
  Undo toast takes each back. Not used: GitHub's suggested reviewers (in the list read they timed the search out; per
  PR about a second each and often empty) and CODEOWNERS (GitHub already asks code owners itself). 2026-12-10, the
  developer: "for PRs with no reviewers assigned, make sure I can add (and bulk add) reviewers in one click"; the
  row's click sent no names and failed on every repository without a saved list ("No reviewers set").
  **Home asks the same people.** The worker keeps one record of who was last asked per repository (`lastAsked`,
  `mergeAsked` in `shared/reviewers.ts`): its recorded requests on every state change, the page's own PRs with people
  on them (`ownAsked`) and every submitted request (`noteAsked`). `askedFor` reads the saved list, the default, then
  that record, and Needs you's ask (`asksForReviewers`, its title with ", asked on #N" for a recent pick), the brief's
  names, `reviewersScope`, and `follow.request-reviewers` / `add_reviewers` with no names all read it, so a repository
  without a saved list asks on Home too, the same people the page names. The client gets the record with the reviewer
  settings (`follow.reviewer-settings` `lastAsked`). **Who may ask:** GitHub lets Triage and up request reviews, Read
  not, so the page's Add reviewers follows `canRequest` (`viewerPermission` TRIAGE or higher, `canAsk`), never merge
  rights: a Triage row keeps its button, a Read row has none and says "Only maintainers can add reviewers here", and
  `pr_batch` refuses it ("can't request reviews here").
- **Send fix** (invariant 397, `a-tracked-pr-sends-its-fix-from-the-page`; `server/pr-send-fix.ts`). A tracked PR whose
  workspace has a repair queued about it carries `repair` (how many of the queued repairs are about it, read from
  stored state at every view, so a send or a new repair shows without a GitHub read). Its row's primary is Send fix on
  Returned to you, and on Waiting on others when its checks failed, shown at rest, not only on hover; the pane adds Send fix to its agent beside Open
  workspace. The click is `follow.pr-batch` `send_fix`: the workspace's queued message goes to its main agent, the
  same send as Send now and `send_repairs` (`engine.sendPending`; it leaves once the agent is free, invariant 56). A
  selection offers Send fix N and sends each workspace's message once however many of its PRs were picked. `pr_batch`
  `send_fix` is the agent's path, with the dry run and confirm; `pr_inbox` rows show `repair`. Refusals: someone
  else's PR, "not in a workspace", "no fix queued". No Undo: a sent message can't be taken back.
- **A page batch replies once queued** (invariant 871, `a-page-batch-replies-once-queued`): the page sends `follow.pr-batch` with
  `ack: true`, so the reply comes as soon as the batch is planned: each PR's outcome reads `running` with the batch's id
  (`batch`), the writes run after the reply, one batch after another (`PrInbox.batches`), and each outcome keeps whom an
  add asked (`reviewers`). The plan reads the saved copy when one is whole (`PrInbox.actingCopy`), never waiting on a fresh
  GitHub search, and the page's read right after the reply passes `settle: true`, which answers once the queue has run
  (capped at `SETTLE_MAX_MS`), so a quick write's final words arrive with that read. The page also reads again every
  1.5 s while any outcome runs (`prsRefetchMs`) and settles the batch,
  its rows and its Undo toast, from those outcomes (`batchResults`, `shared/pr-undo.ts`), never from a reply that waited
  on GitHub. The reply's `running` goes into the page's read at once (`queuedOutcomes`), a running outcome doesn't expire,
  and the worker's stop closes the queue (`PrInbox.close`): PRs that didn't start read failed (`STOPPED_BEFORE`). Every
  planned PR ends settled: a skipped stacked PR reads failed and a sweep at the batch's end fails anything left running.
  Replies and reads carry the worker's `boot`; a queued batch read under another boot (restart, kill, a write held past
  the stop) settles its unanswered PRs as uncertain (`RESTARTED_BEFORE_ANSWER`), which the page keeps on the row as
  unconfirmed; a same-boot read without the batch waits (`QUEUED_KEEP_MS`); an earlier batch never overwrites a later
  batch's outcome on the same PR (`PrInbox.claims`). A done outcome stays on its row until a search asked after it landed
  (`merged-stays-merged`), and each reply carries its place in the worker's order (`turn`), so a slow read never draws
  over a newer one (`newestPrs`, `client/prs-entry.tsx`). Merge has no Undo, so its toast says what happened. An
  agent's `pr_batch` passes no `ack` and still waits for the answers. 2026-12-15: under load, Add reviewers to
  all 8 at ~3.5 s per PR ran past the plugin RPC timeout, and every row read "Not requested: Plugin RPC timed out" while
  the worker asked them all.
- **Undo** (invariant 372; `shared/pr-undo.ts`): after Auto-merge, Turn off auto-merge, Ready for review, Mark as draft,
  Add reviewers or Pick reviewers…, one toast for the whole batch ("Auto-merge on for #12", "Reviewers asked on 3 PRs")
  offers Undo for 8 s (`UNDO_MS`, Follow-up's own ToastHost: Paseo's toast carries no button). Undo runs the inverse
  through `follow.pr-batch` (`UNDO_OF`): auto_merge ↔ auto_merge_off, ready ↔ draft, add_reviewers → remove_reviewers,
  which takes back exactly who each PR was asked (the batch answers `reviewers` per PR; GitHub `DELETE
  …/requested_reviewers`, GitLab `glab mr update --reviewer -login`). An agent undoes the same way: each inverse is a
  `pr_batch` action with the same plan → confirm. On GitLab Approve's toast offers Undo too, which is `unapprove`
  (invariant 409). Merge has no Undo, nor has Approve on GitHub. A batch's plan reads the page's own
  writes for `WRITE_KEEP_MS` (`afterWrite`), since GitHub's search lags a write and a row read as before would refuse
  the Undo ("auto-merge is off"); the rows stay as read, so none jumps section under the developer. The toast shows the
  moment the action is pressed (`undoFlow`), naming every PR the batch asked for, and the forge's answer narrows it to
  what changed or takes it away; an Undo pressed before the answer runs once it says what to take back. Its `UNDO_MS`
  window starts when the answer lands, so a slow write still leaves all of it (`UNDO_WAIT_MS` caps the wait). Add reviewers'
  toast waits for the answer, which says who was asked. While a row's action runs, its word says what it is doing
  ("Turning on…") and its button keeps its own name, spinning (`outcomeButton`); once done, the cell only marks it.
- **The pane** opens beside the list (a resizable split; on a phone, its own screen): the title, branch and changes, the
  actions, the stack, and the description (`follow.pr-detail`). GitHub bodies mix in HTML, which the page never renders
  as HTML: `bodyMarkdown` turns `<img>` into Markdown images, keeps `<details>` and `<summary>` for the parser and drops
  other tags, keeping their words. The parser (`shared/markdown.ts`, invariant 374) reads GitHub's extras: a table is a
  grid whose cells wrap, aligned by its delimiter row, each column at least its head's longest word wide (`columnWidths`,
  invariant 430), and on a box too narrow for its columns or their heads (`tableFits`) each row
  stacks as "head cell" lines, never a sideways scroll; a task item shows a read-only box (checked or not); a
  `<details>` is a fold, its summary line with a chevron, closed unless the tag says `open`. Every other surface that
  reads Markdown (chat, Home, briefs) gets the same. Every image in
  the description, the sent reviews and the thread comments loads through `follow.pr-image` as a data URL and is drawn
  fitted to the column (invariant 443, `server/pr-images.ts`): GitHub's signed attachments, its camo proxy for any other
  host, other https hosts a read paired (public addresses only) and GitLab uploads (invariant 411); at most 5 MB, image
  bytes, `IMAGES_MAX` a PR. Review bots' badges draw too (invariant 490): a safe SVG (`safeSvg`) loads like any image,
  a small image sits inline at the text's height inside its link, and an `<a>` around an image keeps its link. One that
  can't be read is its alt text as a link, never an image glyph. Files come in a later release.
- **Facts** (invariant 376): beside the description on a wide pane (720 px and over), a 280 px column: Status (the
  merge words and Merge when ready, on the developer's own PR, or someone else's only while it is on so it can be
  turned off: `mergeWhenReadyShown`), Checks (a pass/fail/running bar, the failed by name, View all: up to 100 checks in
  place a page at a time, failed first, each opening its run, the rest a link to the forge's checks; else the forge's
  Checks tab), Reviewers (people and bots with their state, Add with the reviewer picker in place on your own open PR,
  asking only those not already asked, so Undo takes back just them; Refresh), Linked (the issues it closes, its branch's
  Linear keys, only those whose team prefix is on a Linear item Follow-up already holds, so "kai/change-2210" is no
  key, and its workspace's linked issues, each opening where it lives; its state in sentence case, `issueStateWord`,
  green when done and muted otherwise, `issueTone`, never the merged purple), Assignees and Labels. Everything rides
  the pane's one request or linked.json; nothing reads Linear for it. On a narrow pane or a phone the column folds into
  Checks · Reviewers · Linked · Assignees lines under the head, each opening in place (with nothing left for Status to
  say, the lines start right under the head's divider, without a second rule). Your own open PR's Description has Edit (a pencil
  in its header row, like Reviewers' Refresh), which opens the forge's editor (GitHub's PR page, GitLab's edit page). `pr_detail` returns the same assignees,
  linked issues and checks.
- **Conversation** (invariants 329, 330): under the description, the PR's review threads, read in the same request as
  the description (`detailQuery`, 1 point measured either way) and kept per head and per the list's update time.
  Open threads come first, oldest first, each with its file and line ("· outdated" when its lines are gone), its
  comments and Reply and Resolve; resolved ones fold under "N resolved", each with Unresolve. Past 50 threads,
  Show more reads the next page (`follow.pr-detail` with `after`). Reply (⌘↵ sends, Esc closes the field), Resolve and
  Unresolve run `follow.pr-thread` on a thread the read returned, never an id alone; a resolve that changes nothing
  writes nothing. Agents read the same threads in `pr_detail` and act with `pr_reply` and `pr_resolve`, planned first
  (`follow.pr-thread-plan`); an agent's reply or resolve is refused where the repository's Review comments setting is
  Fix only or Off (invariant 245) and else goes the way of [Answers on review comments](#answers-on-review-comments), while the developer's own click always runs.
- **Files** (invariant 331): under the conversation, the PR's changed files with what changed and their +/−, read in
  the same request as the description (`files(first: 100)`, still 1 point measured). A file opens its patch in place:
  `follow.pr-patch` reads the REST files page that holds it (`repos/<repo>/pulls/<n>/files`, 100 a page, the list's
  order) once for the PR's head, so every other file on that page opens without a read; nothing is read for a path
  the read didn't list. Patches draw as lines with their numbers (`patchGutter`: on desktop two gutters, old | new, as a unified diff reads; on a phone one gutter of new numbers, a removed line showing its old number dimmed), wrapped (nothing scrolls sideways; a continuation hangs under the line's own indent, `hangingIndent`, tabs to the next 4-column stop, at most 40 columns, 16 on a phone; drawn from the line's own whitespace, so a copy gives the patch line as written; the phone app's text can't size that box, so there a line wraps from the code's edge), the first 400
  and then "N more lines · Open on GitHub"; a file GitHub shows no patch for (binary, too large) says so. Past 100
  files, Show more files reads the next page (`follow.pr-detail` with `filesAfter`). No line comments yet. A line
  under the head, held at the pane's top while it scrolls, reads Description · Conversation N · Files N and jumps to
  each, landing the section's heading below the line's drawn height (`ANCHOR_GAP` under it). Agents read the files in `pr_detail` (`files_after` pages them) and one file's patch with `pr_patch`
  (clipped at 20,000 characters).
- **List or tree, a filter, colours** (invariant 434, `pr-files-tree-and-highlight`): a List / Tree switch beside the
  Files heading picks how the files show. Tree (`fileTree`, `shared/file-tree.ts`) nests them under folder rows, folders
  first and then files, each by name, indented by depth; a chain of single-child folders is one row (`src/lib/util`).
  A folder folds and unfolds on a press (kept per PR while the app runs) and shows its file count while folded, never
  line totals (as on Graphite). A file row says +N in green and −N in red; one with no line changes (a pure rename, an
  image) says its change instead ("renamed", "added"). Names are in the UI font (patches stay monospace); desktop rows
  are dense (`ROW_TREE` 28, `ROW_LIST` 30) and phones keep 44 for touch. Description and Conversation keep a reading
  width (`READING_MAX`, 760). A pane with room for it (2560, `TALK_MIN`) draws Conversation beside Description and then
  the facts, which end where the files end; one without, or a PR nobody has commented on, keeps the facts right beside the text. Files is drawn under the facts and reading row and takes the pane's whole width, so a patch uses a wide
  window. From `COUNTS_BESIDE` (900) a row's counts stand beside its name instead of at the far end. The
  choice is the Display field `prs_files_view` (`list`, the default when absent, or `tree`), so it holds on every device
  and `set_display` sets it. From 4 files (`FILTER_FROM`) a "Filter files" field narrows both views by path words (case
  ignored, `a/b` matches across folders; "3 of 12"); in the tree it opens every folder that holds a match. The open
  file's row is marked (an accent bar and tint). Patches are coloured by language (about 30 by extension or file name,
  `languageOf`) and each removed line paired with an added one marks the words that changed (a longest common run of
  words, punctuation and spaces, `wordChanges`; a pair that shares under half its length, or differs only in indent,
  marks nothing). Both are worked out in the worker (`patchMarks`, `shared/highlight.ts`) and ride `follow.pr-patch` as
  `marks` (runs: `k6_1f4`) and `changed` (`start,length`), one per drawn line, so the client ships no grammar; an
  older worker's reply draws plain. The lexer is line by line with each side's state (a block comment or multi-line
  string opened in context colours the lines under it on both sides; a hunk resets it); lines over 1000 characters stay
  plain. What GitHub and Graphite have that this page doesn't yet: line comments. `pr_patch` stays plain text for agents.
- <a id="all-files"></a>**All: every diff in one scroll** (`all-files-read-in-one-scroll`, `client/pr-files-all.tsx`, `shared/diff-rows.ts`): the
  switch's third choice (saved as the view choice `prs_files`; `set_display` takes `prs_files_view: "all"`), as Graphite's Files page reads; List stays the default. The diffs stand
  under each other in the tree's order. From 860 px (`TREE_FROM`) the file tree stands beside them, held at the top left
  with a scroll of its own; the file in view is marked in it and kept in sight, and a press goes to a file at once. Old
  and new stand side by side from 780 px of diff (`SPLIT_FROM`), else in one column; a new or deleted file always takes the whole width in one column, never beside an empty half; a button picks one column anywhere
  (`prs_diff`). A file's header stays at the top while its diff scrolls and folds it on a press. Filter files narrows the
  tree and the diffs. Beside the list a 1440 window leaves one column without the tree, so a button gives Files the whole page and puts the list
  aside (`prs_files_width`, kept); Esc gives the list back for that visit without changing the choice, and the next Esc closes the PR.
  **Threads stand under the line they are about** (`threads-stand-on-their-line`, invariant 1465.5; `shared/line-threads.ts`,
  `CodeThread` in `client/pr-detail.tsx`): on their side of the diff, with Reply and Resolve; under the bar when their
  line isn't shown; at the file's top for the whole file or code that is gone. A resolved one folds to a line, and the
  tree counts the open ones. N and Shift N go to the next and the previous open one, Enter replies there and E resolves
  (`client/thread-keys.ts`; both keys windows list them). More than 50 threads are read page by page while All shows. In a review session
  Conversation leaves these out.

  **Commenting on lines of code** (invariant 1465.6; `client/line-notes.tsx`, `client/line-press.ts`, `client/open-words.ts`, `shared/line-notes.ts`), in All on an
  open GitHub pull request, in a review session and on the PR's own page alike. The code is for reading: a press, a double press or a drag on it
  opens nothing. The plus beside the line under the mouse opens the box, on it or on the number beside it; a drag from there takes several lines and opens once, on release, and Shift
  takes them from the last one. Dragging over the code selects its text, and a small Comment button stands at the end of it (`client/code-selection.tsx`; C presses it, in a session too): it
  takes the whole lines selected, on their side, but not a last one reached only at its very start; over two files or both sides there is none.
  Words waiting in an open box stay kept on their lines, and code selected beside a box neither moves nor closes it. In a session ↑ ↓ walk the lines, ⇧ takes several and Enter writes there; N and ⇧N stop at
  the developer's own comments too, where Enter edits. The box stands under the lines (one line high at first, as tall as its words later). On a phone a line held down is marked, with a Comment button under it that opens a sheet, where + and −
  take a line more or less. Suggest a change (⌘G, Ctrl G) fills the lines in to edit and is sent as GitHub's own suggestion. Each
  comment waits in the worker with the rest of the review and says so; replies in the code wait too, but on the developer's own PR
  they go at once, as in Conversation. After a Save whose answer was lost the page asks what became of the comment, which only reads (`asking-changes-nothing`):
  words that aren't the saved ones stay an unsaved change in their box, and the verdict stops there. Esc puts the box away with its words, Cancel forgets them.
  Words put away go along with their code after a push, two texts that come to the same lines stay apart, and a verdict asks about them first.
  With two computers that both hold a review of the PR, a comment saved in the one that isn't on screen says so once, with that computer's name.
  A comment sent or deleted elsewhere while it is changed here leaves those words as a new one on the same lines, a reply's in its thread.
  Words whose file or thread left the PR, or whose PR was closed, are listed over the files to copy or delete; letters are keys again there, and a
  verdict asks about them once (`strays`, `kept-words-can-be-seen`). A line further than 3 from a change is
  refused at the press, as GitHub would. After a push the worker says where a comment's lines are (`follow.pr-line-now`, `server/line-moves.ts`,
  `a-place-that-repeats-is-no-proof`): it compares the file on the comment's commit with the file now, each read whole once and kept. The lines go along when nothing down to them changed, or when they
  are still there between worded lines and stand once in each file, both with all that is unchanged above them and with all that is unchanged below (two functions can end alike, and one be deleted); a deleted line only while its file didn't change. The page puts it there if the diff shows its code (`movedLines`); one that can't be placed keeps its old code at
  the file's top, holds the review back, and goes on another line or away. How many wait shows beside the title, in the file tree and in the
  session's queue; the verdict's box lists them, and the session's end names the PRs that still hold some. A session starts a PR the
  developer reviewed before with "What you wrote last time" (before this page was opened): who answered, and whether the code changed.
  Only the rows near the screen are drawn (10 at a time, `CHUNK_ROWS`); the rest is boxes of the height those rows will
  have, worked out from the text and the column width, and the view holds the reader's place when a diff above lands.
  On the web a row is plain elements, not react-native-web's. Patches are read a dozen at a time (`also`,
  `PATCHES_PER_READ`) from the one REST page the worker keeps, so the whole view costs GitHub what opening one file does.
  The bar between hunks says how many unchanged lines are left out, and a press puts them all in; where more than 40 are,
  its two arrows show 20 from either end. After the last hunk the bar shows the next 20 while the file's length isn't
  known, and once a press has read the file it opens all the lines that are left (`unfolding-reads-one-file-once`): `follow.pr-lines` reads that file whole at the PR's head once
  (`repos/<repo>/contents/<path>`), keeps the last dozen, and answers with the patch with every line opened so far in place
  (`server/unfold.ts`), coloured as the rest is. Right after a push GitHub's files page and the PR's read can be of two
  heads, so a patch the files page names another commit for is checked against the file (`patchFits`, printable ASCII only, since GitHub may decode the rest otherwise); when they differ all is read again once, and if they still do the bar says to try again. A read that fails says so on its bar, and a press tries again. A file's header has a **Viewed** box, GitHub's
  own mark (`viewed-is-githubs-mark`, `follow.pr-viewed`): a tick folds the file and dims it in the tree, and shows on
  github.com too. A viewed file starts folded and its patch isn't read until it opens; one pushed to since reads "Changed
  since you viewed it" and is open again. The marks ride the pane's read, and are read again when the view opens or the
  window gets focus, once a minute at most, since a mark made on github.com moves nothing else on the PR. A refused tick
  goes back with a toast. Agents set it with `pr_viewed`, planned. The view draws anywhere
  `Files` does: what it needs from its page (the held line's height, the whole width) comes through `FilesRoomContext`,
  and `patchAllKey` is where a page that reads ahead puts a patch. In the phone app a file's header scrolls with its diff.
- **One PR detail** (invariant 377, `one-pr-detail`): the description, conversation, files and facts are one component,
  `PrDetailBody` (`client/pr-detail.tsx`), drawn by the pane and by the workspace view's PR sheet
  (`client/pr-sheet.tsx`, Home, the panel, the pill and the brief open it). Each brings its own facts: the pane its
  status glyphs, checks, reviewers and labels; the sheet its workspace's facts (required and optional checks with Add to
  repairs, threads, reviewers drawn as the page draws people, a face, a name where the detail read knows one and
  Requested or Reviewed, `sheetReviewers`, the deploy, how fresh the read is) and its merge and reviewer controls, kept in its
  `DialogFrame` with the links under the body (invariant 43). The facts column (invariant 376) lives there too, one
  place per fact: the sheet's own lines already say the checks and reviewers, so under them it shows only what the
  detail read alone knows, Linked and Assignees; Description's Edit is the same on both, shown on the sheet only when
  the read says the developer opened the PR (GitHub's `viewerDidAuthor`, GitLab's author among their logins). The read
  carries the head the caller knows (`follow.pr-detail` `head`), so the sheet never shows an older head's files, and a
  tracked merge request the list never read gets its description from GitLab once. In a box 680 px and over the facts stand in a column beside
  the reading, else above it. Paseo's plugin dialog stops at 520 px, so from a 1200 px window the sheet draws its own
  dialog (`WideDialog`, `client/dialog-frame.tsx`: the host's dim, card, title bar and X, its body scrolling above the
  pinned links), 70 % of the window up to 1040 px (`prSheetWidth`), and its facts stand beside the reading in a column a third of the sheet, 320 to 360 px (`prSheetFacts`; the pane keeps 280), a linked item's state always whole beside its cut title; smaller
  windows and phones keep the host's. The sheet reads `follow.pr-detail` only while it is open and the Pull requests feature is
  on (invariant 328; off, it shows its status as before), keyed by the PR's head and newest thread
  (`subjectOfWorkspacePr`, `shared/pr-subject.ts`), the same read, cache and budget as the pane's. A GitLab merge
  request shows its description only, as in the pane.
- **A PR's head and its text** (invariants 426, 479): under the title, the author's picture and name, then the branch in
  monospace, which a press copies. The description, the conversation, reviews and pending comments share one reading
  style (RichText's `reading` with `text().reading`): softened text, sections apart, bullets one can see, inline code
  without a box.
- **A PR page fills in what its reads already carry** (`tests/pr-view-facts-known.test.ts`). How many approvals a PR
  still needs (`approvalsLeft`) is the strictest of GitHub's branch protection rule and its rulesets, which don't include
  each other, less the approvals of people who can write. A ruleset on trial or switched off asks for nothing (`enforced`). The people asked are named as enough ("you or Dana") only when
  they are: with code owners required, or fewer people asked than approvals needed, the line says who was asked ("2
  approvals needed, asked Dana"). With no number from the forge (GitLab's list has none), or enough approvals and a
  review still required, the line stays "Review required from you and Dana". GitHub has no number, and no
  decision (`reviewDecision` null), for a PR based on another PR's branch, so `stackRules` takes it from the other PRs of the same read: down the stack to the branch it
  lands on, or the default branch when a PR below isn't in the read. A linked Linear issue no workspace holds
  takes its title from Linear's own comment on the PR (`linkbacksOf`: only Linear's app is believed; on a public
  repository that comment has no title), else from the developer's kept Linear queue, at the same Linear address. Both
  ride the page's own request, at the same cost (1 point; a list of 20 PRs costs the same too), and nothing new is read.
- **A + beside Reviewers, Labels and Assignees** (invariant 1468, `tests/pr-add-labels-assignees.test.ts`). One picker
  (`ReviewerPicker`, `kind`), floating over the page beside the text so nothing under it moves; folded and on a phone,
  each line's Add opens it in its line, and Assignees and Labels show there even when empty. Its rows are the matches,
  best first (`pickRows`: the exact name, then what starts with it, then a word in it, then anywhere), and Enter picks
  the marked one, the top one until the arrow keys move it. That Enter is the field's own (`OWN_ENTER`: the form around
  it would take it first); in the empty field Enter sends what is picked, and Cmd/Ctrl+Enter always does. What is typed is the last row, only when no row has exactly
  that name and never while the names are still being read; a label that isn't in the repository's whole list is no row
  ("No label with that name"). The reviewer lists in Settings use the same field. Reviewers shows it on the developer's own open PR (`canAddReviewers`); Labels and
  Assignees on any PR of the list in a GitHub repository they can write to. GitLab's have no + yet. The picker offers the
  repository's first 90 labels and its people, read when its field is used and kept ten minutes, without what the PR
  has; a label past those can be typed, and one the repository doesn't have is refused, never made. Assignees starts
  with the developer checked on their own PR.
  It runs `add_labels`, `add_assignees` and their Undo through `follow.pr-batch`; agents call the same with `pr_batch`
  (`labels`, `assignees`). Undo takes back only what wasn't there before. GitHub leaves out people it can't assign
  without an error, so its answer is read and they are named, in a warning on the page (`left`) and in the agent's result.
  A failed Undo's Retry sends the same names. **A label that joins the merge queue is refused** (`queueLabelIn`),
  on the page's copy and again on the worker's fresh read: putting it on is a merge, and Merge has the checks and the
  rule for agents. Review scene: `--only pr-add`.
- **A PR's text links what it names** (invariant 1447, `server/pr-text-links.ts`). In a PR's title, description and
  conversation, in the pane, the sheet and the hover preview, a bare `#12` is that repository's PR or issue, tracked or not
  (on GitLab `!12` is the merge request and `#12` the issue), and `ACME-12` opens its Linear issue when a linked item gives
  the Linear workspace's address and ACME is one of its teams (`linearHome`, `linearKeyMatches`). Never in code. The worker
  works the addresses out from what it holds and sends them with the description's read (`links`, word to address); the client looks
  each word up (`linkify`), so nothing is read before a hover or a press. GitHub numbers issues and PRs together: an unknown number is a PR link,
  and when its read finds no PR the worker reads the issue (`issue` on the detail, one more point), the preview shows its title and words, and a press opens
  it on GitHub. A press made before that read opens the page as for any PR, and the page then shows the issue the same way with Open on GitHub (never a second window after the press: a popup blocker would swallow it). A six-digit `#112233` is a colour, unless the PR's own number is as long. These
  links wear the accent over a faint underline (`look`). A reply just sent links its refs on the next read. Review scene: `--only prs-text-links`.
  In the title a link keeps the title's colour over a quiet underline, and takes the link look on hover and focus.
- **PR links: a preview on hover, the page on a press** (invariants 461, 462; `shared/pr-link.ts`, `client/pr-link.tsx`, `client/pr-link-seam.tsx`).
  Every PR link in Follow-up goes through one wrapper: RichText's links (a PR URL, `owner/repo#N`, a tracked "#N"),
  Needs you's icon link and Open #N, a row's PR chip, a brief's links and Open PR, a workspace's PR resource lines and
  PR statistics' rows, an agent card's links and ref chips, and a linked item that is a PR. The workspace's PR sheet has
  Open in Pull requests (feature on), which opens the same PR's page there; Back returns to the workspace. Resting on one (or focusing it) opens a popover
  against the link (`previewPlace`, invariant 1015): under it with its top on the link's bottom and its left edge on the
  link's, or above it when the room below is short, moved left only to stay in the window, so the pointer moves straight
  into it; it may cover the card's text. The popover shows the PR as this page shows it: repository and
  number with Open full page and the forge's icon, title and line, state, then `PrDetailBody` with the page's facts,
  read-only. It reads only once open, through the pane's read (`useDescription`), so it shares the pane's cache: a PR
  previewed and then opened draws its detail at once. A plain press (feature on) opens the PR here; a PR the list holds
  opens in the list's pane, any other in the same pane reading itself (`LinkedPane`, invariant 807), drawn at once from its key with Open on GitHub (or
  Graphite, when the pressed link was Graphite's, invariant 23's rule) in its head, then the pane itself once the read
  is in. The description's one request also carries the PR's title, state and list row (`ROW_FIELDS`, `rowNode`,
  `PrDetail.pr`), still 1 point. The loading body's reserved row shows the forge button after 3 s, or at once on a
  failed read. Cmd/Ctrl/Shift-click and the middle button open the browser. On touch, a tap is the press and a
  long-press opens the preview as a sheet (on a phone browser through the link's own touch events, since a web Text has
  no long-press, and the click after it is swallowed). The popover takes the link's font (it portals outside the app's
  root) and hands focus back after a hover open without scrolling. `client/pr-link-seam.tsx` is how kit, RichText and
  KeyboardRoom reach it without an import cycle (invariant 357). Feature off: links open the browser as before and nothing previews.
- <a id="a-pr-beside-its-context"></a>**A PR beside its context** (`a-pr-opens-beside-its-context`; `client/pr-panel.tsx`, placement pure in
  `shared/pr-panel.ts`) is opt-in: the Display field `enable_pr_beside`, off by default (`prBesideOn`; it also needs the
  Pull requests feature). Off, everything above is unchanged: a PR link opens this page, a workspace's PR its sheet, and
  a card's row, an evidence link or a spec its own way. On, all of them open the one PR in one panel, so a second PR
  takes the first one's place. A site that upstream sends elsewhere passes that way to `pressBeside`
  (`client/pr-link.tsx`, or `pressBesideSeam` where an import would cycle), which uses it while the switch is off. No
  code navigates to the page for one PR then except Open full page, Open in Pull requests and the reviewer picker's
  button. The panel has three shapes:
  - **Docked**: a `KeyboardRoom` with room (Home, a workspace's tab) keeps the column the PR was opened from at its own
    width, slides left when it must, and draws the panel at its right (`dockPlace`).
  - **Floating**: a surface with no room of its own (the side panel, a chat card, the pill's popover, the sidebar)
    mounts `PrPanelHost`, which draws the panel in a `Layer` beside what
    was pressed (`floatPlace`), with no dim: the view under it stays live. A `KeyboardRoom` too narrow to dock in floats
    it inside itself; in a `Layer` instead, beside itself when the window has the room there, or over the page when the
    view is under 416 px: the panel's least width (`PANEL_MIN`, 400) and an 8 px gap on each side. A view that gets that
    narrow later keeps the panel inside, 16 px narrower than itself, so it keeps its state. A view that is hidden but
    kept mounted (another tab in front) hides the panel inside it; one in a `Layer` or a sheet, which would stay over
    what is shown next, closes, also when the chat row it came from was scrolled off first. Paseo 0.22 suspends a
    chat that is left: React lets go of what it drew but never touches a `Layer`, so `PanelBox` hides its own. It closes
    the sheets of a workspace that is left itself, before the router enters the new address, so `closePanel` calls no Back
    under a hidden surface. `tests/pr-beside-web.test.ts` has the whole table: how it opened, by what happens next.
    A chat's panel is beside the chat and not one row, because Paseo drops a long chat's rows (over 100 items, all but the
    newest 20 to 60 and the ones near what is read). `withPrPanel` gives each chat row a host, and also what outlives the
    rows: the composer's item (Paseo 0.20+) and Follow-up's sidebar rows. `openPanel` takes the nearest of those to draw
    it (`drawerFor`), so nothing in it starts over; when what draws it goes while the chat is still on screen, `handOn`
    gives it to another, else it closes. `Open.beside` is the chat's scroller: once that is hidden or gone, so is the panel.
    A workspace's PR that a brief opens is such a panel too (`openWorkspacePr`): the panel alone knows it is open, and it
    reads its workspace itself, again each time the list's copy changes (`chatSource`'s `revisionOf`, invariant 290), so it
    says what is true now while the brief's row is gone, and a row that comes back neither opens it again nor takes another
    PR's place. A PR or a workspace that isn't there any more is read once more, and then the panel closes and says why. The brief keeps its own sheet only with the setting off.
  - **Sheet**: under 760 px, and on a phone, the host's modal over the view.

  The view under it never unmounts. Close, Esc and the browser's Back each put back the scrolls the panel's own layout
  moved, leave a scroll the developer made while it was open (also when a PR opened from another surface takes the panel),
  and give focus back to what was pressed. A resize places the panel again without mounting it again, so its tab, scroll
  and focus stay: docked and floating inside the view are one element, both ways. A panel in a `Layer` is elsewhere in the
  document, where a move would start it over, so it floats until it closes, also when its surface gets room to dock
  (`arrange`). A PR followed from the open one takes its place where it stands; one pressed anywhere else is placed anew,
  beside what it was pressed in, in the same box. The open one pressed again in the same view keeps its tab, scroll and
  draft, and closing then returns to that press (`press` of `PrSheet`: its owner's state, new for each press). Pressed in
  another view (a second chat card, whose panel is elsewhere in the document) it starts over there; only its unsent words
  are kept. Beside the view or a sheet is settled at the press and holds whatever width the window gets. Across 768 px
  Paseo builds the view anew: a workspace's PR sheet is kept with the view (`useKept`, invariant 184) and opens again in
  the new one, from its start, so a surface that is unmounted tells the sheet's owner only once it had the time to go with
  it (`dropPanel`'s `gone`). A PR opened from a link or a brief in a workspace view has no such owner and closes; in a chat, which Paseo keeps, it stays. One followed in a sheet whose window has room by then opens beside the view. Each
  takes the focus, and closing gives it back to the last thing pressed outside the panel. A key pressed in the panel never reaches
  the view's own keys behind it; `C` on selected description text works there as in the pane. Esc goes to
  what is being typed or recorded, in the panel or behind it, so someone who writes in the reply box beside the PR keeps
  both; anywhere else it closes the panel. One pressed in the panel, or that closed it, is the panel's whole, keydown, what the
  keyboard repeats while it is held, and keyup, and nothing behind it hears it. A menu, a link's preview or a picture over the panel has it first. Only a
  new press closes the panel: the repeats of an Esc that one of those or a field behind the panel took leave it open and
  reach the view behind, as without a panel. From the composer pill, Esc also closes the pill's popover: Paseo's app takes that
  key before a plugin can.

  The panel is one history entry, a copy of the current one, and the page has one panel: every host's copy of Follow-up
  shares that state (`Symbol.for("paseo-follow-up.pr-panel")`), so another copy's panel ends when one opens. Closing
  goes back over it at once. One that outlived its panel (its view went away, or it was closed on another screen) goes when
  the page next stands on it (`leaveStale`): a moment later when no other screen opened, else on the Back to it. So leaving
  never undoes a navigation, and coming back takes one Back. A PR that replaced one from the screen before notes that
  one's address too (`enterHistory`). Two rare cases still cost one Back that shows nothing new: a
  page reloaded with a PR open, and a second browser Forward onto a closed one's entry. The first knows nothing of the
  panel any more, and skipping the second each time would also block Forward to the screen after it.

  Its reads and writes (description, threads, replies, review, patches, images) go to the host whose workspace tracks
  the PR, else to the Assistant's host (`prOwner`, `client/prs-fleet.tsx`). On the merged Pull requests page, and in a
  panel opened from it, they go to the page's own owner first (`usePageFleet`; the router is around the page's
  KeyboardRoom, which draws the panel). They store nothing on a host, so one that is down is passed over for one that is up: at once when Paseo's
  host list says it is down, else when the call fails unsent (Paseo keeps an offline host's copy loaded, and a copy may
  not know its host yet, `copyHost`). A call that was sent and lost its answer is never made twice. An unsent review is
  the exception (`ON_DRAFTS`): it is kept on the host it was written on, so its calls don't follow the PR's owner. They go
  to that same page's owner there, and to the view's own host everywhere else, as they did before. So with several hosts
  the merged page's box holds only its owner's review: one started in a view on another host isn't in it, and one
  started on the page leaves it when the owner changes (another host's workspace tracks the PR, or none does and
  another host becomes the Assistant's). It stays on its host. Submit names the comments the box shows (`shown`), and a host that lacks one refuses it. A call that names its host (`at`, invariant 1465.4) goes there or nowhere, whoever owns the PR. On the Pull requests page a link in a PR's description opens in the page's own pane, whose Close returns
  to the PR it was read from; picking another PR (a row, a key, a stack's switch) starts over, so Close then closes the
  pane (`usePaneTrail`). A surface with no host at all falls back to the page.
- **Reviews on the description** (invariants 384, 385; `shared/pr-review.ts`, `server/pr-review.ts`,
  `client/pr-review.tsx`): on a GitHub PR, select text in the description (the pane and the workspace PR sheet, one
  `PrDetailBody`) and a **Comment** button shows at the end of the selection; `C` does the same. The composer opens under
  the paragraph the selection ends in (the description is drawn a block at a time, `descriptionBlocks`): the quote in a
  ruled block, the words, Add to review (⌘↵) and Cancel (Esc). The comment then stays there as a **Pending** card with
  its number, Edit and Delete ("Added by <agent>" for an agent's), and its quote stays highlighted (the CSS Custom
  Highlight API on web; no DOM change). On a phone a long-press on a paragraph, list or table offers **Comment on this**;
  the composer docks in Paseo's sheet with that block as the quote, which a tap lets the developer trim. Comments live
  per host in `pr-review-drafts.json` (a text-quote selector: the quote plus 32 characters each side, `quoteOf`,
  `locateQuote`), so they survive a reload and every device shows them; nothing reaches GitHub until Submit. A quote no
  longer in the description says "This text isn't in the description anymore" and still sends. The pane's **Approve**
  is a split button (`ReviewButton`): one click approves while nothing is written; its chevron offers Request changes…
  and Comment…; once a comment or a summary is written it reads **Approve…** and opens the **review box** (a
  popover; a sheet on a phone): each comment (a click goes to it), Summary, Comment / Approve / Request changes, Submit
  and Discard review (two clicks). It starts on Approve where the developer's review is asked and on Comment on their own
  PR, where Approve and Request changes are off with GitHub's reason. **Submit** sends one review in which every
  comment is its **own resolvable thread** (invariant 1122, `a-description-comment-is-a-resolvable-thread`): GitHub
  resolves only threads on files, and "require conversation resolution" counts only those, so each comment on the
  description or an image is a file-level thread (`addPullRequestReviewThread` with `subjectType: FILE`, never a made-up
  line). It sits on the image's own file when the image is a changed file (its link ends in the file's path,
  `imageFile`), else on the first changed file in diff order that still exists (`threadFile`). Its body says plainly
  what it is about and why it sits there ("**On the PR description, not on this file.** GitHub has no resolvable
  general comments, so it sits on the first changed file."), then the quote under **From the description:**, the words,
  and a hidden marker (`<!-- follow-up:description v1 -->`, `threadBody`; an image thread keeps the image and its box
  marker). A box on a PNG shows drawn in, in red: right before the first write `server/box-picture.ts` draws it into the
  description's PNG (`drawBoxOnPng`) and uploads that to the PR's repository as GitHub's own CLI does (no documented
  route: `POST uploads.github.com/user-attachments/assets`), at most 8 seconds for the whole review; its alt says
  where the box is, for whoever reads the text, and the words follow it directly. An image anyone can open is drawn on,
  read without the reviewer's access. In a private repository so is an attachment whose uploader first put it into this
  description (`uploaderPutItIn`): the account id in the address GitHub signs for it is the uploader's, and the
  description's versions (`userContentEdits`, at most 50) say who put it in. Any other goes in words, and so does any
  doubt: GitHub signs an attachment of any private repository the reviewer can read, whichever repository's PR names it,
  and doesn't say which it belongs to, so a copy could show it to people who can't read that repository. Without the picture the
  comment has the original image and the box in words (`a-box-goes-in-the-picture`). The writes, from one read of the PR (its id, state, head, first 100 changed files and the developer's pending
  review): a pending review (`addPullRequestReview` with no verdict, `commit_id` pinned to the head the developer saw),
  or the pending review the developer started on github.com (GitHub keeps one per person per PR, so its comments go
  along); one thread per comment; then `submitPullRequestReview` with the summary (and the pending review's own words
  after it) and the verdict. Each added thread is marked on its comment (`sent`, the pending review's id), so a Submit
  that fails between threads keeps everything and Submit again adds only the rest. A PR with no changed files has
  nowhere for a thread: the composer says so ("No changed files, so this goes in the review's text and can't be
  resolved") and its comments go as `> quote` sections in the one review body, as before (`reviewBody`). A push since
  refuses Approve and Request changes ("Commits were pushed since you looked") and keeps everything, while Comment
  still sends. A toast follows ("Approved #12 with 2 comments", Open on GitHub; no Undo:
  GitHub can't take a review back), and a failure keeps everything and quotes GitHub. A row with unsent comments reads
  **Submit review · N** and opens the pane's review box; batch Approve, `A` and `pr_batch approve` skip it and say why
  ("has 2 comments not sent", `unsentWhy`). **Sent threads read back in place:** the pane draws each thread Follow-up
  sent for the description (`descriptionThread`, by its marker) under the paragraph or image it is about
  (`blockOfThread`), with Reply, Resolve and its resolved state, headed **Description** instead of the file, and leaves it
  out of Conversation and its count; one whose text left the description sits at the end and says so. **A quote is a
  link everywhere** (`QuoteLink`, labelled **From the description**: the composer, a Pending card, a sent thread, a sent
  review's quote, the review box's list): a press scrolls the description to it, marks the quote in the accent and
  underlined (the CSS Custom Highlight API; other quotes stay a soft highlight, found by their context, `placeOf`),
  pulses its block once and rings an image (its box drawn), and keeps it marked until another lands or the same quote
  is pressed again (`landOn`). On a phone (no DOM to mark) the Pull requests pane scrolls the comment's block under its held line, both measured in the window (`RevealContext`, `scrollToView`, the same measure as the section jumps), and the card wears the accent outline; the labelled quote stays the fallback where no pane scroller is given (the workspace PR sheet, a link preview). A quote no longer in the description says so in a toast. Deleting a Pending comment (the card's trash) shows a toast whose **Undo** puts it back with its quote and context or its image and box, and its words, in its place (`restoreAct`). Esc in the composer closes it and keeps the words as a draft for that quote: selecting the same text again brings them back (`composeKey`, per PR and quote); Cancel clears them. Agents: `pr_review` (planned;
  its plan shows the exact review body, each thread's file and body (`threads`), that a box may go as a picture of its own (`pictures`; nothing is uploaded before the confirm) and any refusal; an agent's quote must be in the description as written; refused where Review comments is Fix only or Off,
  like `pr_reply`), and `pr_detail` returns `review`. Image files in Files come later (the design's part 3).
- **Comments on lines of code and answers in threads go with the review** (invariant 1465.6, `a-comment-on-code-goes-with-the-review`;
  GitHub only). They are two more kinds of unsent comment (`line`, `reply`), added, changed, moved and deleted by the same
  ops, and sent through the same pending review. A comment on code goes only for the commit it was written on, which must be
  the newest. Agents write them with `pr_review`, the page under the lines (see Files above).
  **Whose a comment on the pending review is** is told by GitHub's ids and a hash of its words, never by how many there are.
  What is being added is on disk before GitHub is asked (`adding`: its words, its place, those there already with the same words), so when
  the answer is lost the next try looks for that very one first (`settle`): there, it is marked, or taken back when it was changed or
  deleted here since. When more is there than a read brings, one it left out is neither gone nor ours, and nothing is sent, added or taken back. A half of ours on an older commit is cleared only when all of it is ours, word for word; anything
  else there is the developer's, and the review waits (`STARTED_EARLIER`). When the review they went into was submitted, by a
  Submit cut off by a restart or on github.com, they are done with. The page names each comment it adds (`id`): pressed again after a lost
  answer it is the same comment, and one deleted or sent since stays so. **Every add and edit says what it started from**
  (`a-comment-says-what-it-changes`): an add its id, an edit its id and the words it changes (`was`). The worker does an edit only on those
  words, or when the comment has the new ones already. Another text under an id that is taken gets an id of its own; an edit of
  words that changed since, went out or aren't on this computer is refused and says which, and the page keeps what was typed beside what is
  there now. After an answer that didn't come the page reads the review again: the same id with the same words is done. An id ends
  in the server id of the computer it was first tried on, so no other computer is asked about it; it stays between page and worker.
  A comment being added when a review went out is looked for in that review too (`settle`), before anything is sent. While something of a review
  waits, the page asks only the computer it is on (`homeOf`). A Follow-up before 2.12 drops the lines of comments that wait here.
- **One comment by itself** (`one-comment-goes-by-itself`; op `send`, `undo` with the comment's `id`, `now` on an `add` or an
  `edit`). **Send now**, with a check mark, stands beside **Add to review** (⌘⇧↵ / Ctrl ⇧↵) in every box, and under a comment that
  waits. It goes by Submit's own path as a review of that one comment, with no verdict, held 8 seconds like any other
  (`server/held-reviews.ts`, under `heldKey`), so nothing about it is new for a restart or a lost answer. Until it went it can't be
  changed, a review finished meanwhile leaves it out (`left`), and no count has it (`unsent`). GitHub takes no single comment while
  a review of the developer's is open there, and a reply would silently join that one: it comes back with `OPEN_THERE`, under the
  comment in red. The page looks again when Undo is over (`lookIn`) and reads the PR once when it went or came back (`landed`). GitHub only,
  where the worker says so (`single`).
- **What isn't sent** (`Unsent`, client/pr-review.tsx). While comments wait, a bar floats at the bottom of the open PR, in a review session
  and on the PR's own page: how many, **Show** (one after the other) and **Send all** (one comment: **Send**), which sends them as a plain
  comment; on the PR's own page, and in a session while more comments wait on GitHub, it opens the box that lists them first.
  The page ends `UNSENT_ROOM` later, so no line of code stays under it. On a phone it stands above the verdict buttons.
- **A review held for Undo** (invariant 1442, `a-held-review-goes-once`; `server/held-reviews.ts`). GitHub can't take a
  review back, so op `hold` leaves it with the worker for `UNDO_MS` (8 s) and `undo` until then means it never went.
  Closing the app, leaving the page or a plugin reload changes nothing: `pr-review-held.json` keeps it, and the next
  worker sends it or keeps waiting what was left. Holding asks GitHub nothing. When it goes, it goes by the same path as
  Submit, with one difference: **any** verdict, Comment too, is only for the commit seen (`head`); a push since sends
  nothing. Nor does it go in an unsent review the developer started on GitHub on an older commit (`STARTED_EARLIER`):
  GitHub sets a review's commit when it is started, submitting takes no other one, and its docs don't say that it moves.
  The read before the send asks for that commit, so this costs no request. A review that didn't go (a push, GitHub's no, a closed PR) is `returned` with why, and its words are still the
  PR's unsent review, which it never stopped being. When nobody knows whether GitHub took it (the worker was
  killed, the connection broke, GitHub ran out of time), it stays `sending` for `LANDING_MS` (12 s: GitHub works on a
  request for up to 10), then the worker looks for it there, and again (5 s, 30 s, 2 min, then every 10 min) until GitHub
  answers. A reply on a thread is a review of the developer's too (COMMENTED, no words), so the newest one proves nothing:
  `foundAmong` wants this very review, newer than what was there before, with its verdict (or dismissed), its words and its
  commit, or in its own pending review. What it compares with (`before`, `since`, a hash of the `words`, `review`) is on
  disk before the first write. Found: sent. Not found and nothing newer of theirs: not sent. Not found but something newer:
  back with "it isn't clear whether this one arrived", its words kept. A worker that finds one cut off by the last worker
  looks in the same read it sends from, and keeps the first try's `before`. GitHub's typed no (`UNPROCESSABLE`,
  `FORBIDDEN`) needs no looking. One goes at a time. While one waits, a new verdict replaces it and every other change to that
  review is refused; while it goes, everything is, and batch Approve skips the PR ("your review is being sent"). GitHub
  only: a GitLab review is several writes and can't be looked up as one.
- **A review session** (invariant 1465, `a-review-session-goes-one-by-one`; `client/review-session.tsx`, `shared/review-session.ts`).
  **Review N** at the head of Needs your review, or R, opens every PR there one after another: the queue on the left
  where Paseo's sidebar was (a stack together, its base first, in the section's order), the PR on the right with every
  file's diff open (`FilesRoom.all`), and Approve, Request changes and Comment always in one place. The author's
  picture (`Disc`, invariant 393) is on every row, whatever became of the PR, in the header's line and on the end's rows.
  A stack is joined by the Pull requests page's own line (`railLine`) and stands in the list once: a PR of it that comes during the session goes to its
  place there, from the base up, and in another order its undecided ones stay with the decided (`joined`). A verdict or Skip
  opens the next PR at once; that one is read, and on the web drawn out of sight, while the one before is on screen (two
  ahead at most). Every verdict goes through op `hold`, so the worker waits and sends (invariant 1442) and the page only
  shows what it says (`heard`): Undo while it is held, nothing once it left, and a review that came back is **Not sent**
  with why, to do again with its words. After the 8 seconds the page asks `follow.pr-review` (a local read, no GitHub)
  after 1.5 s and then less and less often (`ASK_MS`) until it settles; a session opened again asks about whatever was on
  its way, and one that was left is asked about a few times more, so the list behind loses the PR as soon as its review
  went. Undo is sent at once and names the hold it takes back (`hold`, the page's own id), so it never waits for the
  hold's answer, stops one that arrives after it, and never takes back another window's; until the worker answered, the PR
  reads **Taking it back**. When nobody answers a verdict or its Undo (no connection), the PR reads **Not known yet** and
  takes no verdict. That is settled by the same Undo, sent again until it is answered: its answer (`undone`) proves that
  the review never goes (**Not sent**, or to do again) or that it went (a toast says so, and its words don't come back).
  Approve on a commit already approved from here, with nothing written, says so and sends nothing. Words typed and not sent
  are the PR's unsent review (op `summary`), saved a second after the last letter and when the box closes or another PR
  opens. The page keeps its own copy only until the worker has it (invariant 1465.3), one save at a time, so newer words
  from another device show and the last thing typed stays, an emptied box too. A save that fails is tried again (`ASK_MS`) and
  the box says **Not saved yet** meanwhile. What was typed and
  what was sent but not confirmed is in one kept store that a view only reads (invariant 1465.3, `client/review-words.ts`). It is on the device too, so closing
  the app loses none of it (invariant 1465.7, `words-survive-closing`; on a phone `client/kept-device.ts`): opened again the words are in the box, a verdict nobody
  answered is asked about and never sent again by itself, and one too old for the worker to remember reads **Maybe sent already** with a link to the PR. A Summary typed on the PR's own page that nobody has yet
  opens the session's box by itself, once a visit, as Comment and without taking the keyboard (`a-kept-summary-opens-its-box`, invariant 1465.7): the words are seen
  and go with whichever verdict is given. Showing it writes nothing; typing or a verdict takes it over. Its copy on the device goes once the new words are written there, so with a full storage it stays, and only the new ones show. Changed in another window while the worker is asked about it, it is asked about again. Over words of its own the session shows both, one under the other. One a
  press sent without an answer is asked about first, and stays closed only when the worker knows a review with exactly those words went on this commit. A read that began before a save is dropped, and while a
  review is held or on its way nothing is saved, only asked about. A verdict given here is in that store from before it is sent until the worker says what became of it, so every view
  asks about it and none saves its words; one the worker doesn't know is taken back by its id, and the PR is free again
  and says it wasn't sent. All of it goes only to the computer the review is on, also when a later read of the list missed that one; not connected, it
  waits (invariant 1465.4). With two copies of the page open, the one used last
  saves and asks; when it closes the other goes on. When reading what waits
  on a PR fails, the box says so and it is read again, also on a press. A PR on another computer whose Follow-up is older (its `ReviewView` has no
  `undoById`, invariant 1465.2) can be read but takes no verdict: one line says to update it, with a button that opens the PR's own page. The PR on screen never
  changes by itself: after a push one button, **Show the new commits**, stands in the place of the three verdicts, with how many of
  its files changed when that is known, and until it is pressed no verdict can be given, also when they came
  while a verdict waited or the PR was skipped (the commit looked at is remembered). Unless the PR's own changes are the same
  (`the-same-changes-need-no-second-look`; `follow.pr-changed-since`, `server/same-changes.ts`), as when a PR below it in a stack changed: then the
  verdicts stay and the review goes to the new commit, with nothing to press. The worker compares GitHub's own list of the PR's files on both commits, remembered as the page read them
  (300 files and 1,000,000 characters at most, 8,000,000 for all it remembers, the oldest dropped first), the way `git patch-id` does: every file, its status and name, each hunk's lines and heading, never the line numbers. Where those moved, the file is read on both
  commits and the change has to be where the base's own changes put it, so one that went from a function to another that reads alike is a change. Anything it can't
  tell counts as changed: a file with no patch, one cut short, a page not read, a restart since. (GitHub's list doesn't name a file's mode, so a change of only that isn't seen, here or in the diff.) The page itself stays as it was, and shows
  the new commit once the box opens with comments on lines, which it moves along. Whenever a verdict is off, why stands where the buttons were (its key says it in a toast). Comments started on github.com would go
  along, and until the worker read the PR it isn't known whether there are any (`unread`): Approve opens the box, which says so. A PR that left the list says why only as far as it is known (`leftWhy`), one that others approved by name ("Approved by Rin", `reviewWords`), and takes a
  verdict as long as it is open (`locked`). The facts beside the code are of now (`Newest`) unless they are of commits not looked at yet; the code and description stay as they are. A verdict with words or comments waiting
  shows them in the box first. The PR drawn ahead isn't marked read and loads no image until it is on screen
  (`OutOfSight`); one on screen for a second is read. The keys are the page's only while it is in front, with no menu or
  dialog over it (`keyIsMine`, `client/list-keys.ts`, the lists' own guard). Checks that failed or run stand beside the title and stop nothing. With the box open a letter is always text
  (`sessionPress`), never a verdict, wherever focus is; a verdict within half a second of a move is ignored (a finger
  still on the last one). GitHub only, until GitLab's files show here. Leaving and coming back continues while the app is
  open, for 12 hours. Agents: the session is a way through the page, not a state; its queue is `pr_inbox`, a PR `pr_detail`,
  and every verdict, Undo and the words `pr_review`.
- **Unsent review words: what is known and accepted** (2.12.0; the rules are invariants 1465.3, 1465.6 and 1465.7). These cases are rare
  and were looked at before the release. They aren't new bugs. Only one of them loses words; it says so below.

  Words can be shown or sent twice when:
  - two windows on one computer have the same reply box, or the box on the same line, open and both press Add. They share one
    draft. Within 12 seconds it stays one comment; later it is two;
  - the device's storage is full and the app is closed while Approve is on its way. The comment is back when the app opens
    and can go a second time;
  - the storage is full, and a comment is edited in one window and sent from another. The old words can go a second time;
  - you type on after words that were saved before, or edit a comment while its old words are being sent and then type on. The
    first words can stand twice, or all of it becomes a new comment. You see that in the box before it goes;
  - Add gets no answer, the page is closed, you type more after the same words, and then the Add arrives after all;
  - you have two windows open and one of them already asked whether to send the words again. The other sends them without asking;
  - Follow-up was restarted on the host. After that only exactly the same words are known as sent, not a part of them, and a
    verdict that was undone or replaced before the restart is forgotten.

  Two more cases:
  - Typing on while an edit is being saved can answer that the comment was changed meanwhile. No words are lost.
  - The storage is full, the page said so, and the app is closed: what was typed after that is gone. This is the one real loss.

  Two things that look odd and are meant:
  - Deleting a comment that was changed somewhere else meanwhile is refused ("That comment was changed meanwhile, so it wasn't
    deleted."). The comment stays, with its new words.
  - Two windows of one browser share an open box on the code. When one of them shows a commit where those lines can't be found, the
    box isn't drawn there and stays open in the other. Its words are kept under the line they were typed on.

  The tests don't cover: Submit on the PR's own page with its answer lost and then a restart, more than 500 comments a day, words on
  their way to a phone's own storage, and comments on the description.
- **Reviews on a GitLab merge request** (invariants 409, 410, 411; `server/gitlab-review.ts`, loaded on demand like the
  rest of GitLab, invariant 335): the same comments, box, review box and `pr_review`. The pane's one read is the MR, its
  approvals (`user_has_approved`), the developer's draft notes, and GitLab's version and user
  (each cached an hour per host). Submit, through glab (invariant 336):

  | Step | glab |
  | --- | --- |
  | Each comment, in description order | `glab api --method POST …/merge_requests/<iid>/draft_notes --input <json>` with `note` only (no position); the JSON body keeps glab from reading `:branch` or `@file` in the words |
  | A box on a GitLab upload | read the image (`GET projects/<id>/uploads/<secret>/<file>`, image bytes only, at most 5 MB). A PNG up to 4K (3840 × 2160 pixels): draw the box into its pixels (`drawBoxOnPng`, `server/png-box.ts`, Node's zlib only, async, the same red line as on GitHub), `POST projects/<id>/uploads --form file=@<name>-box.png`, and the note embeds the new upload with the area in its alt ("Orders (red box: top right, …)"), then the words and the marker (`gitlabNote`). Any other type, or a PNG past 4K: no upload; the note embeds the original, then "**In the image above (area):**", the words and the marker |
  | Publish | `POST …/draft_notes/bulk_publish` with `note` (the summary), `reviewer_state` (`reviewed` for Comment, `requested_changes`; none for Approve) and, on GitLab 19.7 and later, `ids` with only ours |
  | Approve | then `POST …/approve -f sha=<head>`, unless the developer already approved |

  An older GitLab publishes every draft the developer has, so the review box says "and N you started on GitLab" and
  the plan lists them. A failed draft deletes the ones made before it and keeps everything local; a publish that may
  have landed reads the drafts back. An approval refused after the publish keeps the comments sent and says so in the
  toast ("The review was sent, but GitLab didn't take the approval: …"). Approve is always sent, your own merge request too: GitLab decides,
  and a refusal shows its own words ("GitLab refused it: …"); its approvals read (`user_can_approve`) decides nothing,
  since gitlab.com answers false for authors it lets approve. Your own merge request never takes Request changes. The toast says Open on GitLab. Not built: the pane's Conversation
  on GitLab (sent reviews aren't read back there, so a box isn't redrawn on its image). An SVG is never uploaded:
  gitlab.com serves one as an `application/octet-stream` attachment, which a browser won't draw.
- **Boxes on description images** (invariant 386; `client/image-viewer.tsx` `DrawMode`, `shared/image-fit.ts`): in the
  pane a description image (one GitHub signed and the pane loaded) opens in the viewer's drawing mode. On desktop the
  pointer is a crosshair over the image; drag a box and the composer opens beside it (left of it when the right has no
  room, `composerSpot`): the image's name and where the box is ("box at the top right"), the words, Add to review (⌘↵)
  and Cancel. Earlier boxes on that image show numbered, and a click on one opens its comment (Save, Delete). **Comment
  on the whole image** at the bottom comments with no box. Keys (`PRS_KEYS`, `boxKey`): B drops a box in the middle,
  arrows move it, ⇧ arrows resize it, ↵ comments on it; Esc closes the composer, then the viewer. Clicking the image
  no longer closes the viewer there (outside it, the X and Esc do). On a phone the viewer opens as before (zoom and
  pan); **Comment** turns drawing on (the zoom pauses until Cancel), Whole image sits under the picture, and the
  composer docks at the bottom above the keyboard. One color marks a box everywhere, drawing to sent: the theme's
  pending color. The description's thumbnail draws each box with its number (`coverRect`), and the Pending card sits
  under the image. A comment stores the image's place (1-based), its alt, the source the body writes and the box as
  fractions; an image that moves keeps its comment (found by its source), and one gone from the description keeps it
  with its name ("This image isn't in the description anymore") and still sends. On Submit, each box is one section of
  the review body: the image again from its raw source (never the signed link, which expires) at width 360,
  "**In the image above, top right, about a third of the width:**" and the words (`areaWords`), and the hidden marker
  `<!-- follow-up:box v1 image=1 x=0.62 y=0.08 w=0.32 h=0.24 -->`; the whole image reads "**On the image above:**".
  `pr_review add` takes `image` and an optional `box` {x, y, w, h}.
- **Sent reviews in Conversation** (invariant 386): the pane's one read also asks for the last 20 sent reviews
  (`submitted`, `reviewsOf`; a bare approval with no words isn't drawn), so the developer's and others' review bodies
  show in Conversation above the threads, each with who, the verdict, when and Open on GitHub. Follow-up's own
  sections are drawn back (`reviewSections`, `ReviewBodyView`): a marked box on its image (its words without the "In the
  image above, …:" lead, GitHub's stand-in for the box; `drawnWords`), and a quote still in the
  description jumps to its place there; anything else is Markdown. `pr_detail` returns them as `reviews`. The request
  stays at 1 point. The developer's own reviews and thread comments read "You" (`reviewerName`, as on the reviewers
  line), with the logins the inbox row already has (`subjectOfInbox(p, row.me)`), never a new read.
- **Keys** (desktop web, invariant 370; `shared/prs-keys.ts`): J/K or ↑/↓ move a row cursor (Home/End jump), G jumps
  to the next section's first row, ↵ or O opens the row in the pane (with the pane open, the cursor carries it), X
  selects the row, ⇧J/⇧K and ⇧click select up or down from where the selection started, M merges and A approves the
  row, or the selection when there is one, and Esc closes the pane, then clears the selection. M and A run exactly
  what the row's button or the batch bar would (`keyBatch` over `batchOf`, the same `follow.pr-batch` path and
  `pr_batch` plan), and do nothing where no row offers it. The walk is Home's (`useListKeys`, invariant 27); the page
  adds its keys through the hook's `onExtra`, so they share its guards: never while typing, never under a menu or
  dialog, only while focus is on the page. / opens the search (below). S (or the header's keyboard icon) shows the keys sheet, which lists only
  the keys that work right now, from `PRS_KEYS`. Every key but two is plain; none is a combo Paseo binds (`PASEO_BOUND`) and
  none means something else on Home. ⌘F (Ctrl+F) opens the search too (Search, below). The other modifier key, ⌘⇧C (Ctrl+Shift+C; `copyLinkKey`), copies the open PR's
  link by pressing the pane's own Copy link (`copyPulse`: its Copied state), else the cursor's row's, as the row menu's
  Copy link does. Either way a success toast says which link and which PR it copied (`copiedKeyText`: "Graphite link to
  #42 copied", "Link to #41 copied"; 2026-12-21, the developer: "when using cmd+shift+c to copy a url, do a nice toast
  to notify"), since the eyes are on the list, not the button; a failed copy shows the error toast. Paseo 0.22 binds no Shift+C combo, and its
  terminal pane keeps its own keys (the page isn't a terminal). On Home, P opens this page while it is on (`homeKey`, `HOME_KEYS`).
- **Row menu** (invariant 371; `shared/pr-menu.ts`): a row's ⋯ (beside its action on desktop, drawn while the pointer
  or focus is on the row), right-click, the menu key or ⇧F10, and a long-press on a phone open one list
  (`prRowMenu`), drawn by Home's row menu (`RowMenu`, invariant 13). The open pane's head carries the same ⋯ (`MoreButton`
  `always`), on a phone too, where no row sits beside the pane (invariant 927). Every row has Open on GitHub (or GitLab), Copy link
  and Send to an agent, or Open workspace instead when a tracked workspace owns the PR. Each section adds its others
  from the design's table, never its own primary: Pick reviewers… on No reviewers yet, Auto-merge on No reviewers yet
  (Turn off auto-merge while it is on, Ready to merge too; a ready PR merges instead, as `pr_batch` refuses), Mark as draft on Waiting on others. An action the forge can't
  take (`FORGE_ACTIONS`) or Dispatch off leaves its item out. Auto-merge and Mark as draft run `follow.pr-batch`; Pick
  reviewers… opens the pane with the reviewer picker (`ReviewerPicker`, Remember saves the list; with no saved list it
  starts with whom the row suggests, `pickerStart`, as the workspace PR sheet's picker starts with `askedFor`) and asks the picked
  logins through `follow.pr-batch` `reviewers` (`pr_batch` takes the same). Each item's `ROW_ACTIONS` entry names its
  tool (`runPrAction`, `client/row-actions.ts`).
- **Custom sections and the gear** (invariant 375; `shared/pr-sections.ts`): Add section, at the end of the sections
  column (after the last card once a PR is open, and on a phone), asks for a name and a filter in GitHub's search words
  (`author:dana`, `base:release`, `repo:example/app label:billing`), at most 6. The filter is searched as
  `is:pr is:open archived:false <filter>`, one more alias in the page's one request, and the section shows the
  developer's open PRs that match, as a card after the built-in ones. It searches GitHub only: GitLab merge requests
  never show in one, the form says so on a page that lists GitLab, and a GitLab-only page offers no Add section. Each
  card's gear holds Sort (the four orders, the current one checked), Start folded or Start open, and Hide (the sections
  column brings it back; a hidden Needs your review has no number in the sidebar either); a custom one adds Rename…, Edit filter…, Move up and Move down, and Delete (with a confirm).
  Every item sends the whole sections value through `follow.set-pr-sections`, as `set_pr_sections` does. A filter
  GitHub refuses (a login or repository that doesn't exist, say) comes back as an error on its alias: that card says
  "GitHub couldn't search this filter" with GitHub's words and an Edit filter button, and `pr_inbox` carries it as the
  section's `filterError`. A new or changed filter is read at once (`filtersChanged`: the page reads again after the
  save, the worker searches on that read), and until its search lands the card and the sections column show a spinner
  where the count goes (`sectionTally`), never an empty count; `pr_inbox` marks it `reading`.
- **Search** (invariant 379; `searchInbox` in `shared/pr-inbox.ts`): "/", ⌘F (Ctrl+F) or the header's search icon opens
  one field under the header; ⌘F with words in it goes back to them, selected. ⌘F works wherever focus is while the list
  is on screen (`client/page-find.ts`, `findOwner`), but stays with another tab or chat in front, an open menu or dialog,
  any other field or editor, and, in a browser, the PR open beside the list (the browser's find searches its words; the
  desktop app has no find, so there it searches the list). It matches a PR's title, number (`#4101` or `4101`), author (name or login), repository and the
  name of the tracked workspace it belongs to, with Home's matcher (`filterItems`), and filters the sections in place:
  each keeps its matches, the counts follow, sections with none hide, All stays in the sections column so each hit shows once, a row found by its workspace's name says
  "Workspace · <name>" on its second line, and the field says how many it found. Esc clears
  and closes it. `pr_inbox` takes the same `query`. A custom section's PRs also stay in their built-in sections; the
  gear's Edit filter… says so under the filter.
- **Waiting on you** (`waitingFor` in `shared/home.ts`, the pane's `WaitingLine`): when the workspace that owns the PR
  waits on the developer, the pane's actions row names its Needs-you item beside Open workspace (the one about this PR
  when the workspace has one), Home's own word and
  line ("Question · …"), and a press opens that item on Home. Phone: the line sits under the dock's state. It reads
  Home's shared model (`useHomeModel`), so it costs no read of its own; a workspace that waits on nothing shows no line.
- **Send to an agent** (the menu and the pane's actions row, "Send to agent" in a phone's dock, where a tracked PR shows Open workspace instead): opens
  Dispatch's form with the PR's link as the source and "Fix review comments" (the developer's own with unresolved
  threads or changes requested), "Work on this PR" (the developer's own with nothing to fix) or "Review this PR"
  (someone else's; "MR" on GitLab) in its note (`sendWords`, `NewRequest.note`). It starts nothing; the developer picks
  the action there (docs/dispatch.md). Agents do the same with `pr_send_to_agent`: dispatch's dry run and confirm,
  with the PR as the source and the same words unless they give a note.
- **Merged PRs in a stack** (invariant 488): the Stack section folds each run of two or more merged PRs into one
  "N merged" row where they sit, above the trunk (`railItems`); a press shows them inline and "Hide N merged" folds
  them again. The PR on screen always keeps its row.
- <a id="paseos-sidebar"></a>**Hide Paseo's sidebar on this page** (the header's Display button, kept per developer as the `prs_sidebar` view
  choice, on by default since 2.12; `shared/sidebar-hold.ts`, `client/paseo-sidebar.ts`, `client/prs-display.tsx`, invariant 1301). Off is
  saved as `shown` and on as `hidden`; with neither the page hides it, once the settings are read. 2.11 knows only `hidden`, and drops
  `shown` with the next choice made there, so the settings sync keeps a `shown` when a copy comes without the choice (`keepSidebarShown`). On, opening
  the page closes Paseo's sidebar and leaving it, for another screen or a workspace, opens it again, but only when
  Follow-up closed it and it is still closed: one the person opens on the page is theirs for that visit. The plugin API
  can't reach the sidebar, so it presses Paseo's own button (`data-testid="menu-button"`, open or not by
  `aria-expanded`); without one nothing happens. Paseo remembers a closed sidebar across restarts, so the note that
  Follow-up closed it is kept on the device too, and the next start opens it unless it lands on this page. Wide web and
  desktop only: on a phone the sidebar is a drawer, and the page has no Display button.
- <a id="back-from-the-page"></a>**Close** (`client/prs-leave.tsx`, `shared/prs-leave.ts`, `shared/workspace-segment.ts`, invariant prs-back-leaves-the-page), at the left of the
  header while Paseo's sidebar is closed, by Follow-up or by the person, on wide web and desktop. One press leaves the page for the
  newest place in the app's history that isn't this page, however much was opened inside it, and the sidebar opens again as on any
  leaving. Its tooltip says where: "Close and go back to" and the workspace's name or Home. Opened directly, or when that workspace was
  archived or is gone, it goes to Follow-up's Home. The history comes from the browser's Navigation API; a browser without it goes
  Home too. Paseo's own close button takes one step back, which can stay on the page. Esc isn't a key for it: the page's own menus,
  search, selection, pane and Stats use it.
- **Group by stack** (the header's switch, invariants 1003 and 1101, kept per developer on the host as the `prs_group`
  view choice, invariant 500, off by default, so a choice saved under 2.9.0 carries over; `shared/pr-stacks.ts`,
  `client/prs-stacks.tsx`). The sections stay exactly as they are, with the same PRs and counts; on, inside each section a stack's PRs sit together as one block, head first and the base (next to
  merge) last, and the block takes the place its best PR has under the section's sort: under Waiting longest a stack
  whose base waits longest leads the section, under Title the stack's first title places it (`connectStacks`, through
  `sortRows(…, blocks)`; ties fall to that PR's key, never the order the read came in). Off, Updated and Waiting
  longest already keep a stack whole the same way, and Title and Changes sort row by row. A block of two or more rows
  opens with one quiet line (`StackCaption`): the rail starts there and runs down through the block, the line names the
  stack (`nameStacks` in `shared/stack-name.ts`, below: the worker names it once and every PR of it carries `stackLabel`; the same name in the place's hover, `pr_inbox`'s `stackName` and the
  pane's Stack header), says where the stack's other PRs sit when some are in another section ("+1 in Returned to
  you", hover "#12 in Returned to you", `stackElsewhere`, `elsewhereCue`) and offers Copy stack. A stack with one PR
  in a section is a plain row with its place. The row's own Merge N still merges the ready run from the base. Every
  section's header shows its sort ("Updated", "Waiting longest", which is "Oldest update" outside Needs your review, where nothing waits for the developer: `sortName`; hover "Sorted by: …", a press opens the section's
  settings, where it changes). Grouped or not, each row of a stack draws a rail node in its left padding joined to the
  stacked rows beside it (`railLinks`), and its place ("2/3") says on hover which stack and where (`stackTip`: "2 of 3
  open in a stack, counting from the base · on #N · under #M", and "also #N in Returned to you" when the stack is
  split). J and K walk the rows in the order drawn. Stacks are base→head chains among the listed PRs (`stacksOf`), so
  Graphite and plain GitHub stacks read the same, each repository's on its own. Which section a stacked PR sits in is
  `buildInbox`'s rule, the same on or off: the developer's own open PR follows its lowest open PR's section (so a PR still in review on
  top of an approved base sits under Ready to merge, its Merge waiting for the PRs under it), unless either is
  Returned to you or the lowest is a colleague's. A colleague's PR sits in its own section whatever its stack does: the ones that ask the
  developer's review under Needs your review, the ones they reviewed under Waiting for author, each part of the stack
  with its own line and where the rest is.
- <a id="a-stacks-name"></a>**A stack's name** (invariant 1003, `shared/stack-name.ts`): what all its PRs have in common. The
  issue key goes first ("ACME-120: Orchard map", `sharedKeys`): each key every title has, in the first title's order and
  spelling (only the first when they are long together); titles without one take the issue every PR is linked to, else
  the key every branch has ("kai/acme-120-map" gives ACME-120). A word and a number that is no issue isn't a key: known
  ones ("SHA-256", "UTF-8", "phase-2", `NOT_KEY`), and in a title any not in capitals with only a space after it. Nothing in a branch tells an
  issue from a counted part for certain, so its key with one digit ("kai/tiles-2-a") counts only when a title or a linked issue on
  the page has the same letters; with two digits or more it always counts, so "kai/tiles-12-a" still gives TILES-12. A key only some PRs have is left out, and one the name
  already says isn't added again. After it comes the first of these that says something: the name its agent registered
  with register_pr; the words its titles share, when they are a name by themselves ("Brisk orchard 2" for "Brisk orchard
  2 #18 - tiles" and "Brisk orchard 2 #19 - labels", `sharedName`); the title of the issue every open PR's branch names,
  when a workspace links that issue (`issue` on the row, from linked.json, no read of Linear); the words its branches
  share ("kai/web-totals" for kai/web-totals-1 and kai/web-totals-2, `sharedPrefix`); any other words its titles share;
  the bottom open PR's title without its key and commit kind (`plainTitle`). The rows keep their own titles. An issue key's letters never name a stack: a key is taken out whole, whatever its separator.
  **In words** (invariant 1438, `server/stack-names.ts`, `shared/stack-ai-name.ts`): with Summaries on, one background
  job on Summaries' agent names every stack that has no answer yet, from its PR titles and nothing else. It comes right after a name an agent registered in plain words, and before everything else
  above; a registered slug ("acme-120-new-logo") also gives way to the words the titles share. The shared key goes in
  front of it as of any name: the job gets the titles without their keys and is told so. A stack whose shared words are a
  name by themselves (`sharedName`) isn't asked about. The worker asks after its own 10-minute read, never because the page
  opened: the page shows the name it works out, and the model's takes its place on a later read. Kept in
  stack-names.json until the stack gets a new title (PRs merged from the bottom keep it); at most 40 calls a day, inside the hourly budget, and an hour's
  wait after a failed call. `checkStackName` refuses a name that is too long, quoted, a branch, a copied title, holds a
  key or number no title has, or shares no word with the titles; that stack then keeps the page's own name.
- **Copy stack** (the copy icon on a stack's quiet line in a section and on the pane's stack rail): Graphite's pasteable stack, one `[#N title](url) \`+a/-d\`` line per
  PR, head first as the rail draws it (`stackCopy`, `refOf`, so GitLab reads `!N`; `prUrl`; a title's `[`, `]`,
  backticks and backslashes escaped; the counts left out when unknown), with the same list as links in `text/html`
  for Slack and Linear (`copyStack`, `copyRich` in `client/row-actions.ts`, the one path every Copy stack takes, the quiet line's and the rail's). It
  only copies; agents read the stack from `pr_inbox`.
- **Its own page** (`PrSites`, `client/pr-sites.tsx`; `prSites` in `shared/forge.ts`): the PR page's head and a review session's have an icon for
  every site the PR opens on, one press each, its name and key in the tooltip: Graphite and GitHub where its repository ships through Graphite (chosen in
  Shipping PRs, or its checkout has `.graphite_repo_config`; gt being installed isn't enough, nor is a Graphite link to it), else its own site alone. In a session the number opens the
  first one, and they stay when a notice stands beside them. O opens the first, ⇧O the other. On the list O still opens the row under the cursor in
  the pane, so it opens the site only of the PR that is open already.
- **Copy link** on the PR page (`PaneCopyLink`, the head's one copy button beside those icons, in `PrPane` and
  `LinkedPane`; its tooltip names ⌘⇧C): the row menu's own copy (`copyPrLink`, quiet on a click: no success toast, since the
  button's own state says it under the pointer; ⌘⇧C's press passes `said` and toasts), then a check and the label "Link copied" for a moment, announced to screen readers; a failed copy
  still toasts.
- **Graphite's link** (2026-12-20): in a repository whose Shipping PRs workflow is Graphite (the row's `graphite`,
  set by the worker from `PrWorkflowService.workflow`), the copy is named Copy Graphite link (`copyLinkLabel`: the row
  menu, the head's button and its tooltip, the keys sheet) and it and ⌘⇧C copy the PR's Graphite page; Copy GitHub
  link (`pr_copy_github_link`) is the next row menu item, so the pane's ⋯ menu has it too; the head keeps one copy
  button, since two look-alike icons need their tooltips to be told apart. A PR opened from a link the list doesn't
  hold has no ⋯ menu, so only its Graphite link.
  `copyLinks` in `shared/forge.ts` picks the two, and `graphiteUrl` there is the one spelling of Graphite's URL. A PR
  opened from a link the list doesn't hold follows the link (`keyCopyLinks`). GitLab, Forgejo and GitHub repositories
  without Graphite copy their own page, with no second item. `pr_inbox` gives agents `graphiteUrl` beside `url` on
  those PRs.
- **Stats** is the page's header switch, List | Stats (the host bar and the heading already name the page): PR statistics ([pr-stats.md](pr-stats.md)) under the same header
  (`?view=stats`). Every way to PR stats opens it there while the page is on, including Home's older `?view=stats`.
- **Reads** (invariants 328, 398): every 60 s while it is on screen, never while it is hidden. With the feature on, the
  worker also reads every 10 minutes in the background (from a minute after start-up) and saves the last search to
  `pr-inbox-cache.json`, so the page opens on its last list at once, even after a restart, and reads again in place. A
  saved list is shown only for the accounts and custom filters it was read with. Every account is searched at once.
  The sidebar row's count reads the worker's copy (`follow.pr-inbox-badge`). Off, nothing is read or saved. Under
  GitHub's reserve it waits and says until when.
- **The first frame** (invariant 1143, `a-click-draws-in-its-frame`): the client keeps the page's last read through the
  last-known seam (`client/prs-kept.ts`, `client/last-known.ts`, invariants 213 and 873), so opening the page draws
  that list in its first frame while the read runs, not after it (it took 203 ms at 0 ms RTT, 452 ms at 300 ms). The
  copy holds what the rows and header draw, never the actions' state (outcomes, the worker's boot) or a past error or
  limit line, so the header says only how old it is ("Updated 5m ago"). With several hosts it is kept under this
  copy's own host with the hosts it merged, and drawn only for the same set. It never acts (invariant 489): a
  press on it is held, its button spinning and its row (or its page's status line) reading "Updating first…", and runs once when the server's read
  replaces the copy, only if each PR is as it was pressed: the same head and base, still offering that action, a merge
  with the same PRs under it (`offerOf`). One that changed is left alone and named in the list's own slot; when the
  read fails, or the page is left first, nothing is done and a toast says so. A second, different action on a PR whose
  first is held is refused with a hint. A section edit is drawn at once and saved when the read lands. Opening a PR
  works at once; its read mark is sent then too.
- **The open PR first** (invariant 807, `prs-open-pr-first`): opening a PR never waits on the list. Its pane reads
  the PR itself (`follow.pr-detail`) and draws at once; on desktop the list's side of the split shows its skeleton and
  fills in when the list lands, and a PR the list doesn't hold stays in the split's pane (`LinkedPane`) instead of
  taking the whole width. The phone's PR screen does the same. A PR already read anywhere (the hover preview, a link,
  an older head) draws from that read while its own runs (`keptDetail`), and the worker keeps a link's read under the
  row's update time, so the list's pane reuses it without a GitHub request. Skeletons (`client/prs-skeleton.tsx`) are
  the real shapes' sizes (sections column, cards and rows, the pane's head, the description and facts), wait
  `SKELETON_DELAY_MS` (250 ms) before showing so a fast read never flashes, breathe through `Skeleton` and hold still
  under reduced motion. A failed read shows its error with Retry; the forge button takes the head's actions row after
  `FALLBACK_MS` (3 s) or at once on a failure.
  Nothing on the page loads as static text (invariant 819, the maintainer 12-15: "I don't want to see static text"): the
  hover preview's unread title, a patch, the reviewer picker's suggestions and PR stats load as skeletons from the
  shared set in `client/motion.tsx` (`AfterDelay`, `Skeleton`, `SkeletonText`, `skeletonColor`); Show more, Reply,
  the review box's buttons, Add reviewers and Merge keep their names and spin (`loading`); a row's action in flight
  turns a `Spinner` beside its word.
- **The waiting line holds its place** (invariant 874, `the-waiting-line-holds-its-place`): when the PR's workspace
  waits on the developer, Home says so before the PR's read (`waitingForPr`), and the head skeleton holds the waiting
  line and Open workspace's slot, so the pane doesn't move when the PR's text lands.
- **Checks past the first 50** (invariant 1215): a row reads 50 checks by name (100 brought heavy accounts back to GitHub's timeout) plus
  GitHub's counts by state in the same query, at no extra cost. `pastPage` (`shared/latest-checks.ts`) turns the counts into
  failed and running checks past that page, without names, so such a PR never reads as passed or ready to merge.
- **Ids first, then the PRs** (invariant 400): each account's read is an ids-only search, then the PRs' fields by id in
  chunks of 20 (`nodes(ids:)`, in parallel, each retried once), so no request runs into GitHub's 10 s timeout. A chunk
  that fails keeps its PRs' rows from the last read and the error line says so; under the reserve no chunk is read and
  the rows stay until GitHub's reset. A chunk costs 2 points.
- **What a refresh costs** (invariant 1516, `a-refresh-pays-for-open-threads-only`): GitHub charges for the nodes a
  query may return, not for those it does. Who began and last wrote in each thread, asked inside every PR, was 20 of
  the 22 points a chunk of 20 PRs cost. The PRs' read now takes only each thread's id and whether it is resolved, and the
  authors of the unresolved ones come by thread id (`threadsByIdQuery`, a hundred at a time, 2 points), under the same
  `pr-page` path. A PR with more than 50 threads has the rest read by its id, a hundred a point (`wholeThreads`). Threads
  GitHub doesn't give keep their last known authors, else the row keeps whose turn it said
  (`keepTurn`), and the error line says the list is partly from the last read.
  `tests/pr-page-points.test.ts` prices an hour of reviewing from the queries' own text (`tests/support/graphql-cost.ts`).
- **After an action, and with few points left** (invariant 1533): the next ask reads the PRs acted on and their stacks
  by id (`rereadTouched`), and the list keeps its own minute. A merge, a queue, a label or another base still reads the
  whole list. Under a fifth of the account's limit the badge's and the worker's reads stop; under a tenth the open page's
  list does too, and only the PRs acted on and those opened in the last ten minutes (at most three) are read, every minute.
- **One review-requested search** (invariant 373): the ranker, the daily message and Settings → Connections' Retry read
  the page's search (`PrInbox.reviewRequests`), never one of their own: its copy while under 10 minutes old
  (`BADGE_MS`), else that same search once, joined with one in flight; Retry reads fresh. With the feature off, that
  read is GitHub only and never wakes the page or its badge (the copy is marked partial,
  so the page reads again before it shows it). An account whose search fails keeps its rows from its last answer,
  and the page says so; an account list gh can't give fails the read, never a search as the active account
  (invariant 394). Measured with
  a fake GitHub over an hour, two accounts: page open 124 calls before, 120 after; page closed 16 before, 12 after;
  feature off 4 before, 4 after (the ranker's two reads, now through the same search).

### Faces

Every person the page draws (a row's author and reviewers, the pane's Reviewers, Assignees and threads, the stats page)
is one face, `Disc` (invariant 393): the person's GitHub or GitLab picture over their initials. The worker reads each
picture once from the forge itself (`server/avatars.ts`: GitHub's avatar host by login; for GitLab, the host's user
record names the picture, fetched only from that host or Gravatar), checks it is an image under 64 KB, and keeps it in
memory for hours, at most 8 MB of pictures in all (the oldest dropped first); the client asks for the faces on screen in batches (`follow.avatars`, `client/face.tsx`) and draws the
`data:` URL, so it never loads a remote image itself. The initials show while a picture loads and whenever there is none
or it fails; a team request keeps the team glyph.

## Issues

Issue triage is the Pull requests page's third tab (List · Stats · Issues), **off by default** (feature `issues`,
Display `enable_issues`; the maintainer, 2026-12-17: "Sure, just make it all configurable and off by default, for example I have
no need for the issues page"). While it is off there is no Issues tab, `triage_issues` and `decide_issue` are not
offered, and nothing about issues is read from GitHub (invariant 1012, `tests/issue-triage-off.test.ts`).

- **The queue.** One repository at a time (the page's repository menu, without All): its open issues, newest first,
  read with one GitHub search (`follow.issue-triage`, `server/issue-triage.ts`), kept 60 s per repository. Settings
  (Settings → Pull requests → Issue triage, `client/issue-triage-settings.tsx`, Display `issue_triage`, yours on
  every host) choose the repositories (none: the ones Follow-up already knows), what the queue holds (unassigned only,
  the default, or all open), label filters, which decision buttons show and whether "Looks like" suggests a
  duplicate.
- **Decisions.** One key each, on a one-line bar: F mine (assigns the developer), D duplicate (asks which issue), N
  not planned, C done, H to an agent (starts a workspace through Dispatch with the issue's link, then records it). The
  cursor moves to the next issue; a decided row stays where it was, dimmed, with its word and Undo (U), for 10 minutes.
  Closing asks nothing beyond GitHub's own reason. Decisions are kept in `issue-triage.json`.
- **Looks like.** Only a confident match: at least two shared words and 40 % of the shorter title's
  (`likelyDuplicates`); otherwise nothing shows.
- **Steady rows.** A background read never moves rows under the pointer: while the pointer is on the list, a newer
  read waits behind an "N updates" pill.
- **Keys.** J/K walk, Enter or O opens the issue, S opens the keys sheet (`triageKeysSheet`).
- **Without a GitHub sign-in** the tab says so and links to Settings; without a repository it says how to add one.
- **Agents.** `triage_issues` reads the queue; `decide_issue` makes one decision or takes one back, planned then
  confirmed, recorded with `by: "agent"` (a hand-off needs the workspace `dispatch` started). `set_feature issues`
  turns the feature on or off.
- Shared logic and copy: `shared/issue-triage.ts` (decisions, keys, the search words, look-alikes), text
  `shared/text/issues.ts`, the view `client/issue-triage.tsx`. Renders: `scripts/shots/issue-triage.mjs` against the
  fake GitHub's issues in `scripts/issue-fixture.mjs`.

## Reviewers

- **Lists.** `shared/reviewers.ts` and `server/reviewer-config.ts` keep `reviewers.json`: per repository plus a
  default.
- **Suggestions.** `ReviewerSuggestions` reads collaborators and teams with `gh api` only when the picker opens,
  caches them for 10 minutes, and never polls.
- **RPCs:** `follow.request-reviewers` (a pick for this PR, optionally remembered), `follow.reviewer-settings`,
  `follow.save-reviewers`, `follow.reviewer-suggestions`.
- **Tools:** `add_reviewers`, `reviewer_settings`, `reviewer_suggestions`, `save_reviewers`.
- **UI:** `client/reviewers.tsx` (Settings → Pull requests → Reviewers: Everywhere, then only the repositories with a
  list of their own, and a search that gives another one its own) and `client/pr-controls.tsx`.

## Deployments

`server/deployments.ts` reports deploy state only for repositories with a **deploy check**: a per-repository `deploy`
entry in `pr-workflow.json` (`deployConfigSchema` in `shared/pr-workflow.ts`: GCP project, service label and name
prefix, roles, registry, image path and names, an optional build-SHA env var). It is host settings, never code
(invariant `public-code-carries-no-host-identifiers`): an agent sets or clears it with `set_pr_workflow` (`deploy`,
planned and confirmed), `pr_workflow` returns it, and Settings → Pull requests → How they ship → the repository's fold shows
it read-only (Deploy check: Production · project, or Not set up). With no config there is no gcloud call.

A fleet read (at most once a minute per configuration) is one Cloud Run services list, filtered by the configured label
and read in process over REST; each serving revision is read once, from its region, since a revision's image never
changes. gcloud runs only for the access token, reused for 45 minutes (invariant `cloud-run-reads-in-process`): a 401
or 403 drops it and retries once, and every read is aborted after 8 s. Tasks with `trigger: deploy` wait for it
([workspaces.md](workspaces.md)).

**A check that can't work says so** (invariant 438.2, `a-deploy-check-that-cant-work-says-so`, `shared/deploy-wait.ts`).
Every configured role needs a service: one without any fails the whole check, and part of the roles never counts as
deployed. The reason ("no Cloud Run service for site") is on each PR's deployment (`failing`, its evidence too), on the
repository's line in Settings and `pr_workflow`'s `deployFailing`, and in place of "After #1 deploys" on a task that
waits for it. `update_obligation` and `set_task_trigger` add a `note` when the task they save waits for a deploy whose
check fails, or has a deploy trigger where no check is set up (a known answer at once, a first read for up to 3 s after
the save). `server/deploy-health.ts` keeps since when each check has failed (`deploy-check.json`, so a plugin reload
doesn't start the count again; a good read, a changed configuration or 2 hours without a read does): after 3 hours all of
them are one Home row, "The deploy check isn't working", whose Open Settings opens the repositories. Its x (`dismiss_item`
for agents) hides it until the check works again or its configuration changes, also over a gap with no reads. A PR already
seen deployed stays deployed when a later read fails, so its tasks stay due. Only Cloud Run is read: a role that runs elsewhere
reads as missing.

**In a resting workspace too** (invariant 438.3, `a-resting-workspace-still-learns-its-deploy`,
`server/resting-deploys.ts`). A resting workspace's PRs aren't read by the regular pass, so its unconfirmed deploys get
their own look after it, every 5 minutes: each merged PR an open task waits for, and 10 of the others in turn, so a
machine that sets up its first deploy check doesn't compare every old PR at once. It asks the deploy check and nothing
else. A task that comes due is queued and waits for Send, or goes out once the workspace is in use again.

**Is the merge in production** (invariant 438, `the-deploy-check-reads-no-diff`): one REST compare per (merge, serving
commit), cached for good, from production to the merge, `compare/<prod>...<merge>?per_page=1`. Its diff is what the
merge has that production lacks, so once deployed it is empty and the answer is a few hundred bytes ("behind" or
"identical": deployed; "ahead" or "diverged": pending). The other direction diffed everything merged since the PR and
grew past the 4 MB read limit (2026-12-13 live). A local `git merge-base --is-ancestor` would cost nothing, but the
worker has no checkout it can name for a deploy repository, and GraphQL's `compare` takes refs, not commits.

**A failing read backs off** (invariant 438, `a-failing-read-backs-off`, `server/read-backoff.ts`): a failed ancestry
compare or branch-rules read rests a minute, then twice as long after each failure up to 30 minutes, and a GitHub
limit rests until its reset; a failed fleet read retries on the next refresh (15 s), then doubles the same way. None is
retried on every tick.

**Limits rest per bucket** (`github-limits-rest-per-bucket`, `httpApi`): GitHub counts REST core, GraphQL and search
apart, so a token rests per (token, bucket) (`bucketOf`, or the answer's `x-ratelimit-resource`); a spent core never
stops the token's GraphQL reads, nor the reverse. A secondary limit (`retry-after` with budget left) rests every
bucket. The Pull requests page's pane keeps its last read when a limit stops a fresh one and says "GitHub limit
reached, updates again at <time>" (`limitedUntil`, `limitLine`) instead of an error.

## GitHub usage

Invariant 439. Every request Follow-up sends GitHub (`httpApi` in `server/github-api.ts`, and the gh CLI fallback in
`server/github.ts`) is recorded by `GithubUsage` (`server/github-usage.ts`) per minute, kept 24 hours in
`github-usage.json`: the path that made it, its bucket, the account (its `@login` when known), calls, units (GraphQL
points from the answer's `rateLimit.cost`, 1 per REST call), failed, not modified and held. A caller names its path
with `withGithub({ path })`; an untagged request counts as `other`. The paths and their plain labels are
`GITHUB_PATHS` and `PATH_LABEL` (`shared/github-usage.ts`).

- **Budget**: every answer's `x-ratelimit-*` headers set the (account, bucket) budget: limit, remaining, reset and tier
  (`tierOf`: `normal`, `reserve` under 20 % left, `critical` under 100).
- **Counters** (`a-bucket-is-its-lowest-counter`): GitHub can charge one bucket on two counters at once, each with its
  own reset, and an answer reports only the counter it was charged to (2026-12-16 live: one account's GraphQL answers
  alternated between resets six minutes apart, 3,523 and 4,595 left). Each counter is kept by its reset and dropped
  once that passes (`noteCounter`, `lowestCounter` in `shared/poll.ts`); Settings shows the lowest one still running
  and the tier reads that same one. Resets within a minute are one counter and a bucket keeps at most `MAX_COUNTERS`
  (`capCounters`, dropping the fullest), since a reply with no reset gets a guessed one. The poller's per-owner budget (`Github.budget`, `waitUntil`) works the same way.
  So the counts per path are what GitHub charged across every counter, and no single `rate_limit` read sums them.
- **Priority** (`clicks-first-background-last`): a client RPC runs as `click`, an agent tool's call (a native tool, or
  an RPC with `agentId` from the bridge) as `agent`, anything else as `background`. `holds(tier, priority)`: `reserve`
  holds background, `critical` holds everything but clicks. A held request is never sent: it throws a limit error with
  `held: true`, counted as held, and the poller doesn't mark its own budget spent for it (`heldBack`).
- **Conditional REST reads** (`rest-reads-are-conditional`): a non-raw REST GET sends the ETag of its last 200
  (`if-none-match`, at most 200 kept per token and URL, bodies up to 512 KB); GitHub's 304 doesn't count against the
  limit and the kept body answers it.
- **Warnings**: a path past 20 % (`WARN_SHARE`) of its bucket's hourly limit in the last hour is a warning line.
- **Agents' gh commands** (`agents-gh-commands-are-counted`): the provider hook's PostToolUse appends each shell
  call's gh command words (`gh pr view`, `gh api`; never arguments, never `gh auth`) to `hook-state/gh-commands.jsonl`;
  the worker takes the file every 10 minutes and on each read (`ingestCommands`) and counts them per minute.
- **Reading it**: `follow.github-usage` and the `activity` tool (as `cost.github`, unchanged) return the view (`githubUsageView`): accounts and
  their buckets with any hold (since, until, reason), paths for the last hour with their last ok and failed times,
  warnings, the day's totals, an hourly series per bucket and the agents' gh command counts. The usage page draws it
  ([usage.md](usage.md#github)).

**No deploy check** (a fresh install, or the window between an install and the private seed that writes it):
`server/github.ts` keeps each merged PR's last observation and evidence, marks it `notSetUp`, and a deploy-triggered
task waits with "Deploy check not set up for owner/repo" without firing, erroring or changing state
(`shared/task-trigger.ts`). When the config returns, the next read replaces the mark. Tests:
`tests/deployments.test.ts`, `tests/deploy-check-says-so.test.ts`, `tests/deploy-wait-note.test.ts`, `tests/github-poll-cost.test.ts`.

## Send to Paseo (browser companion)

`server/browser-bridge.ts` and `server/pr-owner.ts`:

- **The integration surface.** The optional integration uses only:
  - `follow.pr-owner`: the recorded registering agent;
  - `follow.pr-workspaces`: the read-only browser view (titles, ids, main-agent status and the Home one-line state,
    at most three, nothing for repositories outside the advertised scope). Each row also carries `tone`
    (`attention | danger | success | accent | muted`), the color Home paints that state with (its first badge's tone,
    else its headline's; running and sending are `accent`), so the extension colors the GitHub button without parsing
    the English. A claim whose main agent is closed stays as `agentStatus: "closed"`, group `needs`,
    "Needs you · Agent closed" (`attention`), or "Done · ready to archive" when the work is done; a claim whose agent
    couldn't be read at all is left out, since unknown isn't closed. Both fields are additive: older extensions
    ignore them;
  - the scoped exchange `follow.browser-exchange`.

  No inventory, messages, paths or credentials cross these RPCs.
- **Scope.** The exchange advertises at most 100 repository identities from active tracked PRs. It starts with no
  repository scopes until the extension echoes its selected exact scopes.
- **Graphite's Merge when ready** is toggled through the paired extension, confirmed in Chrome
  (`follow.pr-control-status`, `follow.browser-status`; tools `pr_controls`, `browser_status`).
- **Unknown toggle state never means off.**
- **Long stacks go in batches** (invariant `pr-scale-lists-batch-not-throw`). One exchange command carries at most
  `BROWSER_BATCH` (50) PRs, a bound the extension enforces too. `BrowserBridge.request` splits a longer list into
  consecutive commands and merges the results; a write that stops after changing earlier batches reads `uncertain`.
  PR numbers in a result say the first few and "+N more" (`prRefs`), so a result never outgrows its 2000-char text.

### Setting it up

Send to Paseo is optional: a Paseo plugin (`send-to-paseo`, the local bridge) plus a Chrome extension. A developer who
doesn't know it exists learns it in two places that draw the same card (`client/send-to-paseo.tsx`): setup's step ends
with an optional "On the pull request" group, and Settings → Connections has its row under Works well with, which opens for it (without the picture). The card
says what it gives in one line, shows Follow-up's own README picture of it (synthetic data, the theme's variant), and
then two steps, each with its detected state (invariant 260, `send-to-paseo-setup-says-what-is-true`):

1. **The plugin.** `server/send-to-paseo.ts` reads Paseo's plugin list (`listPlugins`) for the `send-to-paseo` row and,
   when it runs, the plugin's own cheap `send-to-paseo.summary` RPC (`{ serverId }`, the daemon's id from
   `PASEO_SERVER_ID` or `$PASEO_HOME/server-id`) for its bridge state and pairing. Not installed: a one-click
   **Install** (`follow.set-up-send-to-paseo` `install`: Paseo's own `installPluginSource` with `npm:send-to-paseo`,
   what `paseo plugin install send-to-paseo` runs), with the command beside it. It answers `installing` at once and the
   card's check reads the result back; a failed install says why. Turned off in Paseo: **Turn on** (`enablePlugin`).
   Failed to start, or its bridge isn't running: says so and where to look.
2. **The Chrome extension, paired.** A link to the Chrome Web Store and send-to-paseo's own three pairing steps (open
   Send to Paseo in the sidebar, Copy the pairing token, paste it into the extension's options). Paired is what the
   plugin reports (`paired`, set by the first authenticated request from the extension).

States: `absent`, `installing`, `off` (`disabled` when Turn on fixes it), `unpaired`, `working`, `unknown` (installed
and its pairing unreadable, or the plugin list unreadable: never read as absent) and `checking` (no answer within
`REPLY_MS`, 300 ms; the read finishes into the 10 s cache, so the RPC always answers in time). The card checks every
5 s only while it is on screen and until it works; nothing else polls. Once it works Settings shows one quiet
"Working: paired with Chrome" line, and setup's done page says so; while it doesn't, nothing nags: never in Needs you,
Home or a notice. Agents: `send_to_paseo_status` and the planned `set_up_send_to_paseo` (pairing stays the developer's).
Renders: `scripts/screenshots.mjs --only send-setup` installs `scripts/send-to-paseo-stub.ts` (same id and summary
RPC, no bridge) through the real Install (`FOLLOW_UP_SEND_TO_PASEO_SOURCE`, harness only) and shoots each state.
Tests: `tests/send-to-paseo-setup.test.ts`.

Tests: `tests/pr-actions.test.ts`, `tests/pr-scale.test.ts`, `tests/pr-owner.test.ts`, `tests/github.test.ts`, `tests/graphite.test.ts`,
`tests/reviewers.test.ts`, `tests/reviewer-config.test.ts`, `tests/deployments.test.ts`.
