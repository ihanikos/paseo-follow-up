1053. **An incomplete same-runner round reads more before it fails** (`incomplete-reads-more`).

When the round can't form its PAIRS base/head pairs (an idle reading out of phase is dropped before pairing, or a read
went missing), `pairedVerdict` sets `more` with reason `incomplete` while the round has read fewer than
2 × SPLIT_PAIRS times. The round then reads another base/head batch, as it does for pairs that split
(pairs-that-disagree-read-more), and judges the pairs it has. Only a round out of reads stays incomplete, and that
fails, so too few pairs never pass an over-budget reading. Budgets and limits don't move. The batch ends at the read that
gives every leg its verdict (`moreSettled`): two clear pairs, neither split nor close under the limit, decide alone within
or over, and no later read is looked at. 2026-12-28: a round (run 52278025746) had two clear pairs, -8 and -2, at read 6
and read on into the round's deadline, which failed a PR whose verdict was within. 2026-12-18, #1009: one base
read out of phase left the round 1 pair of 2, and the PR failed on its own over-budget reading, though every pair the
round read put the head under its base. Guarded by `tests/scale-paired-incomplete.test.ts` (that shape passes after
the extra batch, a real step still fails, that run's readings stop at read 6, a round that stops early gives the
verdict of all eight, two clear pairs give one verdict whatever a third or fourth pair reads, readings out of phase past the cap stay incomplete and fail, and the round
reads one more batch on `more`).
