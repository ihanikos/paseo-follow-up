#!/bin/sh
# Wait (folded in from paseo-wait 0.0.1). Invoked by the agent's native Bash tool, never by the plugin worker.
# It records "started" once and writes an atomic exit receipt (result.json), the only proof of completion.
set -u
umask 077
job_directory=$1
working_directory=$2
job_command=$3
if ! mkdir "$job_directory/started" 2>/dev/null; then
  echo 'This prepared job has already started; prepare a new job to run it again.' >&2
  exit 125
fi
finish() {
  job_status=$?
  trap - EXIT
  if [ -e "$job_directory/timed-out" ]; then
    printf '{"exitCode":%s,"timedOut":true}\n' "$job_status" > "$job_directory/result.tmp"
  else
    printf '{"exitCode":%s}\n' "$job_status" > "$job_directory/result.tmp"
  fi
  mv "$job_directory/result.tmp" "$job_directory/result.json"
  exit "$job_status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
cd "$working_directory" || exit 126
# A time limit (seconds) written at prepare: the command is stopped after it (TERM, then KILL 30 s later), so a
# job that never finishes (an unbounded poll loop) can't keep the machine busy forever. Exit 124 means it hit the
# limit; the receipt records that. Without timeout(1) (macOS) the command runs unbounded, as before.
#
# GNU timeout puts itself and the command in a new process group, so a TERM sent to this runner's group (Stop,
# Claude Code killing the background task) wouldn't reach the job, and a foreground child would hold this shell's
# TERM trap until it exited. So timeout runs in the background and every TERM, INT or HUP is forwarded to it; timeout
# passes it on to the command's group (and KILLs it 30 s later if it's still there). The job's stdin is /dev/null
# (an asynchronous command's default), which a Wait job never reads.
job_limit=$(cat "$job_directory/timeout" 2>/dev/null || true)
if [ -n "$job_limit" ] && command -v timeout >/dev/null 2>&1; then
  # The trap is set first, so a signal that lands before timeout has started is passed on once it has. It never
  # changes a trap: with INT ignored after the first stop, bash was seen looping for good at full CPU on a single stop.
  job_pid= job_stop= job_trapped=
  trap 'job_stop=1 job_trapped=1; [ -n "$job_pid" ] && kill -TERM "$job_pid" 2>/dev/null' TERM INT HUP
  # The command's own exit is written down by a small shell around it. After a stop, wait can't be trusted with it: a
  # signal that lands as the job ends makes bash answer with the signal, or with -1 and the exit lost for good.
  # That shell traps the stop instead of ignoring it, so the command gets it as usual, and it outlives the command.
  timeout -k 30 "$job_limit" sh -c '
    trap : TERM INT HUP
    bash -c "$1"
    job_exit=$?
    trap "" TERM HUP
    echo "$job_exit" > "$2.tmp" && mv "$2.tmp" "$2"
    exit "$job_exit"
  ' follow-up-job "$job_command" "$job_directory/exit" &
  job_pid=$!
  if [ -n "$job_stop" ]; then kill -TERM "$job_pid" 2>/dev/null; fi
  # Without a stop the first wait is the answer. After one, the job has ended once its exit is written; until then a
  # signal pays for each further wait, and two waits in a row that no signal interrupted end it (bash can answer one of
  # those with a signal it already handled). Never kill -0: a pid's state proves nothing (a-job-runner-always-ends).
  # "Not a child" after an earlier answer: the shell already handed the status over.
  job_status= job_quiet=0
  while :; do
    job_trapped=
    wait "$job_pid"
    job_wait=$?
    if [ "$job_wait" -eq 127 ] && [ -n "$job_status" ]; then break; fi
    job_status=$job_wait
    if [ -z "$job_stop" ] || [ -s "$job_directory/exit" ]; then break; fi
    if [ -n "$job_trapped" ]; then job_quiet=0; else job_quiet=$((job_quiet + 1)); fi
    if [ "$job_quiet" -ge 2 ]; then break; fi
  done
  if [ -n "$job_stop" ]; then
    # No exit written: the job never started or was killed, so it was stopped (143) unless wait says 137 (KILL).
    # Some coreutils versions report the limit when timeout itself is signalled, so it counts only without a stop.
    if [ -s "$job_directory/exit" ]; then read -r job_status < "$job_directory/exit"
    else
      if [ "$job_status" -ne 137 ]; then job_status=143; fi
      # A stop in the instant timeout has started the command but not yet noted its pid ends timeout alone. The command
      # is still in timeout's process group, so the stop goes there: no job outlives its runner.
      # (-s, since dash refuses kill -TERM -- -pid.)
      kill -s TERM -- "-$job_pid" 2>/dev/null
    fi
  elif [ "$job_status" -eq 124 ]; then
    : > "$job_directory/timed-out"
  fi
  exit "$job_status"
fi
bash -c "$job_command"
exit $?
