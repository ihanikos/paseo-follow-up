# Wait for background jobs

This was the standalone paseo-wait plugin, folded in at 1.4.0-beta.24. Claude agents often start a long command in
the background and end the turn "waiting for a notification". Wait lets them hold for the result instead.

## Paseo 0.16: retired

Paseo 0.16 advertises `features.agentBackgroundWork`: it tracks an agent's background shell jobs, shows them with
Stop, and wakes the agent when one finishes, at no model cost while it waits. On such a host Wait attaches no tools
and doesn't set `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0`. It sets `FOLLOW_UP_BACKGROUND_WORK=1` instead, and the
SessionStart hook gives `backgroundWorkInstruction` (`server/mcp.mjs`): run it with `run_in_background=true`, end
the turn, confirm the exit code when woken. The switch's line in Settings → Agents (in the fold at the end of the first card) says so under its hint (reason `host`, shown with the switch on or off), and the switch
reads "Let long commands run in the background": it only adds that guidance to new sessions. The same switch, labels and
standalone check still apply. Everything below is Paseo 0.15. Delete Wait when Follow-up requires 0.16.

- `server/host-features.ts`: `hostFeature` reads the daemon's `server_info.features` once and keeps the first real
  answer. A failed read answers false, so Wait stays as on 0.15.

## How it works

1. `wait_prepare_job({description, command, timeoutSeconds?})` records a job and returns the exact `bashCommand`.
   It runs nothing. The time limit defaults to 3 h (at most 12 h) and is written to the job's `timeout` file.
2. The agent runs that command with native Bash and `run_in_background=true`. The command uses `nodeRuntime()` from
   `server/job-guard.ts` to select the executable and environment: Node on a CLI host; `ELECTRON_RUN_AS_NODE=1`
   on Electron, using the stable AppImage path when present. It spawns the runner
   (`wait/run-job.sh`, from `server/wait-runner.sh`) in a new session
   (`spawn` with `detached: true`), on Linux and macOS without a `setsid` binary. Claude's launcher streams output
   and returns the runner's exit code; other shells return at once and supply `outputPath`. The runner survives
   the launch shell exiting or its process group receiving SIGKILL. In native Bash mode, TERM, INT and HUP are
   deliberately forwarded to the runner's group, and the launcher waits for its receipt and exit.
3. `wait_for_job({jobId, max_wait_seconds})` holds for up to 60 s (default 30). It returns `completed` or `failed`
   with the exit code, `still_pending`, or `new_message`.
4. `wait_get_job({jobId})` reads a job's status.

## Files

- `server/wait.ts`: the `Wait` class.
  - `open(request)` attaches the tools at session open.
  - `standaloneWaitInstalled` and `waitStatus` decide whether Wait is on.
  - `WAIT_TOOLS` lists the tools; `WAIT_LABEL` is `follow-up-wait/enabled`.
- `server/wait-jobs.ts`: `WaitJobs`, the job store under `wait/jobs/<agentId>/<jobId>/`.
- `server/wait-runner.sh`: the runner, generated into `server/wait-runner-source.ts`.
- `shared/wait.ts`: `waitStatusSchema` and the Settings copy.
- `index.server.ts`: `withWait` wraps the session_open handler; `currentWait` feeds Settings.

## Rules

- **Native tools only.** No loopback MCP, no process per agent or job. A wait holds two timers, plus at most one
  agent refresh a second to notice a new message, and only while it waits.
- **Proof of completion.** Only the runner's atomic exit receipt (`result.json`) proves completion. An elapsed wait
  or missing output is `still_pending`, never success. Symlinked or malformed receipts are rejected.
- **Time limit.** The runner runs the command under `timeout -k 30 <limit>`, so a job that never ends (an unbounded
  poll loop) can't keep the machine awake all night. Exit 124 writes `"timedOut": true` into the receipt, and
  `wait_for_job` says the command was stopped, not that it finished. A command that itself exits 124 reads as timed
  out too. Without `timeout(1)` (macOS) commands run unbounded, as before.
- **No escaped jobs.** GNU `timeout` moves the job into its own process group, so the runner starts it in the
  background and forwards TERM, INT and HUP to it. A TERM to the runner or to its own group
  stops the job and still writes a receipt. Claude's native launcher forwards TERM, INT and HUP to the runner's
  group, so deliberately killing its background task stops the command too, including without timeout on PATH.
  It installs those handlers before it spawns the runner, so a stop that lands the moment the job starts reaches
  it too (`a-stop-reaches-a-job-that-just-started`).
  A stop interrupts the runner's wait on timeout, so after one the receipt takes the exit that a small shell around the
  command wrote to the job's `exit` file, even when the command ends at the same moment
  (`a-stopped-job-keeps-its-own-exit`, invariant 506).
  The runner handles HUP on that fallback path as well. SIGKILL cannot be forwarded: killing the launch group
  that way leaves the runner alive to write the command's receipt. Detached launchers return at once; their
  runner is independent of later launch-shell cleanup. The job's stdin is `/dev/null`.
- **Ownership.** Each job is scoped by the daemon's agent id and cwd. A tool input with an `agentId` is rejected.
- **Stop and new messages.** Stop cancels the wait, and a new message ends it with `new_message`. Neither kills the
  job.
- **Every provider.** Wait attaches to any interactive session (`providerCaps(...).wait`, `shared/provider-support.ts`)
  and sets `FOLLOW_UP_WAIT=1`. Claude Code also gets `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` and backgrounds the
  command with native Bash `run_in_background`. Any other provider gets a command that detaches itself
  (a short Node launcher detaches the runner, redirects output to the job's `output.log`, and calls `unref()`;
  `wait_prepare_job` returns `outputPath`), so any shell tool starts it and
  returns at once; the receipt is the same `result.json`. The Paseo 0.16 host's own background work is Claude Code's,
  so there only Claude sessions get `FOLLOW_UP_BACKGROUND_WORK` instead of the tools.
- **Guidance.** `waitInstruction` in `server/mcp.mjs` reaches the agent through the SessionStart hook or the system
  prompt ([hooks.md](hooks.md)), for either way of starting the command.

## When it's off

- **Settings.** The switch "Let long commands run in the background" in Settings → Agents turns it off (`enable_wait: false` in `agents.json`; RPC
  `follow.set-wait`, tool `set_wait_for_jobs`).
- **No double install.** While Paseo's `config.json` lists `paseo-wait` as installed and not disabled, Settings
  shows "The separate Wait plugin is installed. Disable it to use Follow-up's built-in Wait".
- **Paseo 0.16.** Settings says the host runs background jobs itself (above).
- **No plugin tools.** On hosts that don't serve plugin tools (Paseo 0.14, or the agent MCP off), Settings explains
  it.
- **Labels.** It's also off for agents labelled `follow-up-wait/enabled=false`, `paseo-wait/enabled=false` or
  `plugin-tools/enabled=false`.

## Tests

- **Unit:** `tests/wait.test.ts`, `tests/wait-jobs.test.ts` and `tests/wait-host.test.ts` (0.16).
- **Live:** `scripts/check-wait.mjs` (`npm run test:wait`, part of `test:install`) drives real Claude Haiku agents
  in an isolated in-process daemon. Cases: adoption, repeat, failure, stop, message, reload, standalone.
  - It skips with exit 0 when there are no Claude credentials or Paseo is below 0.15 (CI).
  - `npm run test:wait-live` fails instead of skipping.
  - `--cases a,b` re-runs single cases.
  - `npm run test:wait-live -- --codex --cases codex` adds a real Codex agent in full-access mode. It copies
    only auth.json into an isolated Codex home, launches the prepared command through exec_command, and checks
    the output and terminal receipt. The default test:install check uses Claude only; Codex is opt-in.
  - Keep the adoption prompt free of Wait's tool names.
- **Client:** `client/agents-page.tsx` (`WaitRow`).
