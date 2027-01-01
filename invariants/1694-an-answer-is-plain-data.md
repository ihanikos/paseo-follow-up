1694. **An answer is plain data** (`an-answer-is-plain-data`). Paseo (0.21 on) sends an RPC's answer and a feed's push as they are, by
   structured clone. A part of a store's draft carried out of a `mutate` callback is a Proxy, which can't be cloned: the send
   throws outside every handler, the worker ends, and Paseo doesn't start a plugin again (2027-01-01: `exclude_stack`, since
   2.10). So a write returns its record from the callback, which the store hands on detached, and never through an outer
   variable. Behind that, the one door every answer and push leaves by (`leavingFrom` in `server/held-plans.ts`, in `handle` and
   `serve` of `index.server.ts`) makes a draft in it plain and logs the call's name, nothing it held; an answer without
   one leaves as the same object, never copied. Guarded by `tests/an-answer-is-plain-data.test.ts`,
   `tests/the-worker-answers-plain-data.test.ts` and `tests/exclude-stack-after-write.test.ts`.
