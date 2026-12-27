1366. **A chat line waits for the lock.** (`a-line-waits-for-the-lock`) Until this worker holds `worker.lock`, the
   Telegram and Slack lines and their saved messages are the previous worker's. So whatever starts or changes one
   (`telegram_send`, `slack_send`, `telegram_act`, `slack_act`, the token boxes in Settings) asks `requireReady` first
   and is refused with "Waiting for the previous Follow-up worker to exit", and Slack's switch turned on meanwhile starts
   the line once the lock is held. The status calls still answer, so Settings shows the lines while it waits,
   but what they read then (pairing, settings, Slack's line) isn't kept: a later save would write it over what the
   previous worker saved since. It matters
   only when Paseo stopped unexpectedly and its old worker is still going away; on a reload Paseo waits for that one
   itself. Guarded by `tests/line-waits-for-the-lock.test.ts` (the real worker, on a folder another process holds, then
   given the lock).
