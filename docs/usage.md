# Follow-up activity

One page for what Follow-up does on its own: is it healthy right now, what runs and when, what it did, and what it
cost. It absorbs the old usage page and the log ("Done while you were away"). The page is `client/activity.tsx`; its
model is pure (`followUpActivity`, `shared/activity-page.ts`) and `follow.plugin-activity` returns it. Invariant 440
(AGENTS.md) holds the rules.

## Activity

### Ways in

- Home's header: the **Activity** button, the word with its icon. Its dot is red while a job that is on is failing,
  amber while something is held (memory, a GitHub limit, an AI account's limit for a day), and absent otherwise (`activityTone`). It rides
  `follow.usage` and the home feed, so it costs no read of its own (invariant 18). On a phone the word shows when the
  window is at least `ACTIVITY_LABEL_MIN` (480) wide; Home's search row is full below that, so the icon and dot stay
  alone and the accessible name still says it.
- ⌘K "Follow-up: Activity" (it replaced "Follow-up: Usage" and "Follow-up: Log", which still find it).
- Home's meter line: "Follow-up: …" opens it at AI, the Paseo memory meter at Machine.
- The workspace panel's Activity card: "All of Follow-up's activity →".
- A failure shown elsewhere links to its story (`ActivityLink`, `client/activity-link.tsx`):
  - Home's hold line (auto-sends paused): "Why →", at Right now;
  - the Pull requests page's "GitHub limit low" or "Couldn't read GitHub" line: "See GitHub use →", at GitHub;
  - a failed source in Settings → Connections: "History →", at Running and coming up;
  - the Updates notice after a rolled-back install: "Details →", at Running and coming up.
- Links into it: Home's view `activity` with `section` (`now`, `jobs`, `did`, `cost`, `ai`, `github`, `machine`) and
  `period`. The old `?view=usage` opens it at AI and `?view=log` at What it did, for today.

### Layout

One scroll. Columns follow the measured width: one below 760 (and on phones), two below 1500 (jobs and what it did |
cost), three below 2100 and four above (Machine sits under What it did; at four, the When chart spans AI and GitHub).
Below `NARROW_WIDTH` (900, a phone or a panel-sized window) the AI lines and GitHub's paths show four rows, then
"Show all N" (invariant 63). An empty section is left out, except What it did, which says "Nothing yet in this period".

### The headline and Right now

The headline is "Running normally" (when it last checked, the next check, jobs due within the hour), "Starting up" on a
fresh install (no workspace followed, nothing run), or the worst problem and since when. Problems rank by impact:

1. a pause of all background work ("Paused: Paseo is short on memory since 12:00");
2. background AI work held by an account's limit for a day or more ("Background AI work has waited since Tue 10:42",
   [below](#a-hold-that-lasts-a-day));
3. a GitHub limit used up ("GitHub is limiting Follow-up since 11:42");
4. one job failing ("Update check failing since 09:00").

Right now lists every problem in that order, each with what Follow-up does about it and its one action: Retry
(`follow.retry-job`) for a failing job, See GitHub use for a limit, Open Settings → Connections for Compass and the morning
round, Open Settings → Agents for held AI work. The four tiles under the headline are the page's index: Right now ("1 failing · 2 held", since when; healthy:
"7 on · 3 off", counted from the same lists as the jobs), AI, GitHub and Machine.

### A hold that lasts a day

A short wait for an account's limit is normal and stays on the row it holds. One that lasts `LONG_HOLD_MS` (24 hours) is
said (`a-day-long-hold-is-said`, `DayHolds`, `server/day-hold.ts`): at the top of Right now, with why and until when, on
the rows of the jobs it holds ("waits: AI limit"), on Home's dot, and in one message to the Assistant (once per hold; with none yet, once there is one). It is checked on the
Summaries loop's ten-minute pass for the agents background AI work runs on now, and only while some of that work is on
(`agentsUsed`: Sources counts once a source that is on needs AI). Jobs behind one limit are one hold; two limits are two.
With another host's Assistant, only Summaries counts here. When no reset time is known the words say so, and when it is
asked again.
It asks `AiJobs.hold`, so no model runs. A hold ends when there is room, another agent is picked, or its time passes: a
5-hour limit that fills again is a new one. Follow-up's own hourly budget is never a day's hold. `ai-holds.json` keeps
since when across a restart.

### Running and coming up: the job register

`JobRuns` (`server/job-runs.ts`) is an in-memory map the existing loops report to where they already start, finish and
fail, saved to `job-runs.json` with a 60 s flush. It adds no timer, read or call. Each job (`JOB_IDS`) has its last
start, ok and failure (one line, a URL replaced by "a link", at most 120 characters), what holds it, its next run and
its runs per hour for 8 days:

| Job | Reported by |
| --- | --- |
| Checking PRs | the engine loop (held while the governor pauses it) |
| Summaries | the summaries loop |
| AI priority, Morning round | the ranker's and the queue's ticks |
| Compass | `Compass.tick`, which returns the read it ran |
| Open pull requests | the Pull requests page's warm-up (held on memory) |
| PR statistics | `PrStats`' `onRun` after a pass with repositories due |
| Update check | the updater's `onChecked` after every check |
| Scheduled task messages | each pass after the engine's tick |
| Wait jobs | each session Wait sets up |

A job whose feature is off isn't listed; the line under the list names the off ones and links to Settings. Rows with a
feature carry its switch.

### What it did

The period's counts (repairs sent, answers delivered, summaries written, Home ranked, PRs checked) and Follow-up's own
log rows, scoped to Home's filters and paged. The rows come from each host's worker (`follow.log`, newest first, at most
`LOG_LINES_MAX` after Home's filters), read again when the list moves, at most every 15 s, and once more when a change
lands inside those 15 s: the list carries no settled batches. The rows stay on screen while a new read runs. A host
gets 10 s; one that is offline or slow drops out without holding the others. A host on an older Follow-up has no
`follow.log`; its rows come from its own list, which still carries them. Any other failure is not
replaced by the local copy. A line first says how many things it left for the developer on Home. A pass
over no followed workspace counts no PR check.

### What it cost

- **When**: one chart with two lanes, AI tokens and GitHub requests, in 15-minute bars for the window, hours for
  today and days for the week, with the busiest period named.
- **AI**: Follow-up's own model use (below).
- **GitHub**: each account's REST, GraphQL and search budget with any hold, the last hour per read path, warnings for a
  path over 20 % of a bucket, agents' gh commands and the last 24 hours (below).
- **Machine**: Follow-up's own memory (resident) and CPU (the governor's `process.cpuUsage` samples over the last
  minute, timed on the monotonic clock), Paseo's memory against its limit, and background work held today (the
  governor's level changes).

### Agents

`activity` returns the whole page's model for a period; `cost.ai` is `usage_stats`' model and `cost.github` is
`follow.github-usage`'s view unchanged, so one tool replaces `github_usage` (the RPC stays). `retry_job` is the page's
Retry. Acting on a line uses the settings' own tools (`set_feature`, `set_agent_setting`, `set_compass`,
`set_follow_settings`).

## What AI counts

Every row of the usage record (`usage.jsonl`, invariant 203): Follow-up's own jobs and the turns it starts in agents
(Auto-send repairs, the Assistant, recovery, Dispatch, the Stop hook's reminders). Never the developer's own agents.
The model is pure (`usageStats`, `shared/usage-stats.ts`) and the section is `AiUsage` in `client/usage-stats.tsx`.

- `featureOf` maps a row's `name` to a feature (Summaries, AI priority, Compass, Brief sources, Auto-send repairs…).
- Tokens are input (cached input included, which counts against limits) plus output. A call whose provider reported
  none reads "—" or "N not reported by the provider", never 0.
- Held calls (`ok: false`, reason `ceiling`, `usage` or `paced`) spent nothing: not counted, one quiet line each.
- `byItself`: `background`, `schedule` and `agent` triggers ran on their own; `developer` and `open` are clicks.
- Price (invariant 391, `a-turn-costs-its-own-delta`): a job's cost is its own; an agent turn's is the change in the
  agent's running total across the turn (Paseo's `lastUsage.totalCostUsd` is a running total, not the turn's). A change
  Follow-up can't know is uncosted, and agent-turn rows from before the delta read as uncosted. An uncosted call is
  never $0: a dollar total covers priced calls and says "for N of M calls" (`priceWords`), and the share of the limit
  leaves them out and reads "At least N%" (from 1 %; below it, "Under 1%").

The section:

1. One number. With Smart Session's window cost (`plugin-data/smart-session/window-usage.json` `{ costUsd, since }`;
   `machineCostOf` uses it only when `since` covers the window's start, and `limitShare` adds Follow-up's own jobs,
   which run outside Paseo's agents and so aren't in it): "About 17% of your 5-hour limit", weighted by API price, and
   the meter split into Follow-up's part and the rest. Without it: Follow-up's tokens, and the unsplit meter beside
   them. Amber only here and on the meter link, from 10%; Today's "N times an average day" from 3×.
2. Where it went: one row per feature, largest first; lines under 3% fold into one row (on a narrow page, four rows
   then "Show all N").
3. Under a heavy line (a quarter of Follow-up's use and at least 200k tokens; Auto-send from half): one sentence, the
   cheaper setting as one button, and the feature's own switch. The button writes the setting Settings writes
   (`set-agent-setting` with the role's whole saved entry and the one change merged in, `set-compass`, each
   workspace's Auto-send); it shows a toast and turns into Undo, which writes back exactly what was there. The switch is
   the feature registry's (`follow.set-feature`, invariant 242), or Auto-send's default for new workspaces.
4. Nothing used yet: what will use tokens, from the switches that are on.

### Several hosts

With Follow-up on two hosts or more, the AI section sums every host (invariant 508,
`the-usage-page-sums-every-host`, `shared/usage-fleet.ts`). Each host still records its own use (it's that machine's
provider login), and its budget guards stay its own (invariant 203); only the page is merged, as Home's lists are
(invariant 402).

- The page reads each host's own use through that host's copy (`follow.usage-stats` with `scope: "host"`) and hands
  them to the mounted copy's Activity read (`follow.plugin-activity`'s `hosts`), which merges them (`mergeUsageStats`).
  So the headline, the AI tile, What it did, the When chart and every line count every host.
- What is about this machine or this moment stays the mounted host's: the period's range and bars (another host's
  tokens land in the bar their time falls in; hosts in other time zones see "today" by this host's clock), the meter,
  the switches. The 5-hour share counts the hosts on the mounted host's meter account (Follow-up's cost over every
  Claude call on those machines); another account's host isn't on that meter. Today's "N times an average day" sums
  each host's day and average (`averageDay`); an older copy that can't say leaves the ratio out.
- A heavy line's tip comes from the first host that has one (its settings are the same everywhere, invariant 481);
  Auto-send's button covers every host's workspaces, and each workspace's switch writes to its own host's copy.
- One quiet line under the number names each host's part ("Every host: dev-box 1.2M · laptop 340k"), and one line for
  each host that isn't counted: offline, its read failed, or (an agent's read) not seen lately. A line's split by host
  is in its tokens' hover and its spoken label; Auto-send's workspaces say which host they're on. GitHub and Machine
  stay the mounted host's and their headings name it ("GitHub · dev-box").
- Agents: the page also hands every other copy what it read (`follow.usage-seen`, kept in memory, sent when it changed
  and at least every 10 minutes while open). `usage_stats` and `activity` on any host sum the other hosts as last
  handed over for 30 minutes (`USAGE_SEEN_MS`), and `hosts` says, per host, whether it was counted and when it was
  seen; a host not counted carries `note`, why in plain words (offline, not read in the last 30 minutes, or never read
  since this host started: every host with Follow-up the app last named is listed). Workers never call each other. With one host nothing changes.

## GitHub

What Follow-up spent of each GitHub account's limits, per path, from `follow.github-usage` (agents: `activity`'s
`cost.github`). The data, its priorities and its warnings are invariant 439 ([prs.md](prs.md#github-usage)).

## Home's meter line

`follow.usage` and the home feed carry `own` (`ownWindow`): Follow-up's tokens and calls in the current window and,
with the window cost, its part of the meter. Home draws "Follow-up: about 17 of the 62%" (or "Follow-up 1.2M tokens
in 5h") after the meters and opens Activity at AI on a click. They also carry `activity`, the header button's dot. No
read of its own: it rides the meters' value, so it moves when they do (invariant 18). Nothing is drawn before
Follow-up used a model in the window.
