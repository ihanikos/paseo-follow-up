# Follow-up

**Every agent, one inbox.**

Your agents work in parallel. Your attention doesn't. Agent tools are organised around chats you visit one by one;
Follow-up is organised around your attention instead. The work comes to you, in one place, ranked.

## What it does

- **Every workspace in one place.** Every project and every Paseo host on one screen, each workspace with its state, a
  summary, and the issues, threads and docs it's about. Finished ones leave the list, ready to archive together.
- **One inbox of what needs you, ranked by AI.** Questions, failed checks, reviews and merges from every workspace in
  one list. Agents ask for decisions as cards with lettered options and a recommendation, answered in seconds from the row. Your other Paseo plugins can ask there too.
- **Automatic follow-ups, through merge, deploy and after.** Failed checks, conflicts and review comments go back to
  the agent that made the PR. After the merge, its tasks come due when the PR deploys or on a set day.
- **Every pull request you're on,** GitHub and GitLab, on one page sorted by what each needs from you. Approve, merge
  and review from there, or preview any PR link on hover. Merges use your merge queue.
- **Dispatch starts new work** from a Linear issue, a link or a sentence: Follow-up makes the workspace, starts the
  agent and tracks it.
- **An Assistant that knows all of it.** Ask one agent with every workspace's context anything from Home.
  It answers, or passes your words to the right agent. Each day it has a message for you: what moved and your
  main tasks. Message it from your phone through your own Telegram bot.
- **Catch up** after a meeting or a morning away, one card at a time, on desktop or phone.
- **PR statistics** show who opens, merges and reviews PRs, and how long reviews take.
- **Any provider:** agents on Claude Code, Codex, OpenCode, Pi, Copilot, Cursor and more get every Follow-up feature.

It never merges, requests reviewers, archives, answers a question for you or wakes a resting agent on its own.

## Updates

Follow-up tells you when a new version is out, and you install it. It never updates on its own unless you
turn on Install automatically, in setup or in Settings → General. Off there stops the regular checks.

If you installed from Paseo's plugin list, the first update moves Follow-up to npm, so later versions don't wait for the
list's review. Your settings and data stay. Each version's npm provenance and hash are checked before it installs, and
Follow-up goes back to the old version if the new one fails.

## Requirements

You need Paseo 0.15 or later and Node 22+ on the machine Paseo runs on. A signed-in GitHub CLI there is optional and
turns on the PR features; a signed-in GitLab CLI does the same for GitLab merge requests. Then open Follow-up in Paseo's sidebar: a two-minute setup walks you through the rest.

The optional Send to Paseo setup installs and starts the send-to-paseo package from npm, only after you click Install
or approve an agent's request.

It runs on your machine with your own sign-ins.
[What it reads and writes](https://github.com/tomgrin10/paseo-follow-up/blob/main/docs/data-access.md).
