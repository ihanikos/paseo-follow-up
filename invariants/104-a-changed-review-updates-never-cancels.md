104. **A changed review is an update, never a cancel** (`a-changed-review-updates-never-cancels`). A sent batch whose
   item got new content on GitHub (the same review, new threads or replies: its task key still open with a new
   fingerprint) is superseded, never "No longer needed"; the next message tells the agent what moved in counts
   (`taskUpdate`, `shared/send-decision.ts`). "No longer needed" is only for an item GitHub stopped showing. A batch
   the agent answered keeps its outcome and words: a later GitHub change or the developer's Retry marks it `movedOn`
   (changed, gone, retried, duplicate), which takes it out of Needs you and the queue (`holdsQueue`, `stuckBatch`)
   and reads muted in Activity, never as a failure, with GitHub as the one that changed ("#270 changed on GitHub · the
   next message says what's new", then "sent again with what's new" once a later message carried it, `changedOnGithub`
   in `shared/activity.ts`). `acknowledge_batch` `in_progress` (the agent or its own subagent
   is on it) settles the batch without failure, and its unchanged items aren't sent again until GitHub changes or
   background work seen after the answer, or the agent's own wait for that PR's checks, ends (`workSeen`), for at most `IN_PROGRESS_MAX_MS` (`inProgressHolds`). The
   answering turn's own end is never that end: 2026-12-27, a batch answered `in_progress` "comes back 1 to 3 minutes later
   with nothing changed on GitHub", though the tool promises "not resent until that ends or GitHub changes"; the agent
   had ended its turn to wait for its checks. The reply says `in_progress`, not `completed`, which is how it is stored. A helper
   inside the agent's own session (a provider subagent) counts as that work too (`an-answer-in-progress-sees-its-helper`):
   Paseo reports it neither as background work nor as an agent, so while an answer holds, `observe` asks for it, and a
   pass that couldn't look at the agents (`runtimeReason`) ends nothing. Asked for that alone, a failed read of the
   helpers holds nothing else: new items and other repairs go as before. #1668: Follow-up asked only while a message was
   unanswered, so the answer itself hid the helper, and the same review came back while it still worked. A busy signal that can't clear never holds auto-sends: an
   agent in error or closed has no background work (`backgroundCount`), and other agents' work keeps a sent message
   open at most `IN_PROGRESS_MAX_MS`. State an older release left heals at start-up (`healBatches`, logged in counts
   only). 2026-11-23: in one workspace a churning review made a new message every few minutes and each sent one was
   cancelled seconds later as "No longer needed"; the agent's "already on it" showed as "The repairs didn't finish",
   Retry sent the identical items again twice, and a blocked answer held the queue. Guarded by
   `tests/review-batch-churn.test.ts`, `tests/an-answer-in-progress-sees-its-helper.test.ts`, `tests/blocked-batch-resolves.test.ts` and `INVARIANTS`.
