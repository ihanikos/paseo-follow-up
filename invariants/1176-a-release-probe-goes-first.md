1176. **A release's probe goes first in the probe slots, and one head has one probe** (`a-release-probe-goes-first`).

A release's scale-drift probe (`scripts/scale-probe.mjs --release-check`) never waits behind other runs that have not
started. Right before its probe queues, or on a rerun while it still has legs waiting, the releaser's token cancels
every `scale-probe.yml` and `scale-planted.yml` run ahead of it that has no leg started:
- A run with any leg started is never touched, so no running leg is cut; its other legs keep their place.
- The state is read again right before each cancel; a run whose leg started meanwhile is left.
- A probe a newer one covers is dropped: same base, its head that newer probe's head or an earlier commit of it. The
  newer probe counts only while it may still decide (unfinished, or finished with success); the release's own counts.
- Every other cancelled run still decides something (a probe of another base or off main, any planted run). Each
  cancel prints its run and the exact `gh workflow run` that starts it again before the cancel call ("cancelling",
  then the outcome), so a kill at any point leaves the way back in the log. In a `finally`, each is started again
  behind the release's probe with the same inputs and ref, printing the old and new run ids. A TERM or INT stops the
  cancels (nothing more is cancelled once it came), waits for the cancel in flight, starts every cancelled run again
  (sharing a re-queue already under way, never two at once) and only then exits. A failed start of the release's own probe still starts them again;
  a failed cancel leaves the run as it was.
- All of this happens before the wait's clock starts. A wait under 5 min (`--wait-min 1`, the `SKIP_DRIFT_OK` call:
  the release goes ahead whatever the probe says) moves nobody's runs.

One head has one probe, whoever started it. A release reuses the probe main's push started (`--ensure`) whether it is
queued (then it goes first), partly running, or finished with a verdict, matching its title by commit (a short sha, a
full sha, or a tag that resolves to one). A cancelled or failed probe (any conclusion but success) is never reused, so
a new one starts. When main's scale-drift-probe job for the head is still going or just finished, the release waits
for its run to show before dispatching. The automatic paths tag their runs with who started them (the workflow's `by`
input, `[ensure]`, `[release]`, or `[round2]` and up for more pairs of a head, in the title). When both dispatch one
round at once anyway, each keeps the oldest live automatic run of that round for the head and cancels the other automatic one if no leg started, so both read one run. A probe
started by hand (`--start`, no tag) is always a new run: it is never cancelled by this, and never cancels another; a
run that can't be told apart is left, and two run. On a timeout the release exits 3 naming the probe and
"Rerun the release when it's done" (a beta goes on instead, a-probe-says-when-it-cant-tell); a rerun reads its verdict without cancelling anything.

Nothing else changes: the probe slots stay two (invariant 963, ten jobs at most), and neither probe workflow gets
`actions: write`; the judge's `next-round` job has it, only to start a round.

2026-12-21: a release's probe sat 40 min behind two others, never finished inside the release's 45-min wait, and the
beta shipped on `SKIP_DRIFT_OK`. The orchestrator: "A release's probe goes first and gets both existing slots", stay at
10 jobs; a release of a head reuses the probe main's push started, in every state.

Guarded by `tests/release-probe-first.test.ts` (what is cancelled, dropped or started again and in what order; a
failed start; only a successful finished probe covers; a failed cancel; the short wait; reuse in every state and the
dispatch race both ways; a hand-started twin is left; `--start` always runs a new probe) and
`tests/scale-drift-window.test.ts`.
