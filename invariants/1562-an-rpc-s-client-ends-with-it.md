1562. **An RPC's client ends with it** (`an-rpc-s-client-ends-with-it`). The Paseo client an RPC is handed is good only inside
   that RPC, so no handler gets it and nothing keeps it. `handle()` in index.server.ts gives every handler Paseo's API over
   the worker's own connection (`server/lasting-api.ts`), and everything that runs later uses the same one: timers, starts,
   the message lines, a pressed card, the archive review, summaries. It is there from the worker's start, before any hook ran,
   and no RPC that ends can close it. A plan the Assistant holds runs on the confirming call's. A chat row, which Paseo takes
   only from a plugin's own client, goes through Follow-up's own RPC (`server/plugin-call.ts`), the one handler that is given
   that client, and it is done before that RPC returns.
   2026-12-28, Paseo 0.23.0: it closes that client when the handler returns, or after 30 seconds while the handler still
   runs. A start made after the reply failed every time. Hooks and native tools keep a client that lasts, on 0.22.4 and
   0.23.0 both.
   Guarded by `tests/rpc-client-ends.test.ts` (the real worker with RPC clients that close, and a scan of every handler).
