1506. **A change keeps what it does not name** (`a-change-keeps-what-it-does-not-name`, `server/saved-parts.ts`). An agent's tool
   changes the fields its call names. Every other saved field stays, and null for the record resets it.
   Null for one part that can be missing clears that part (`CLEARS`, `server/rpc-bridge.ts`), and the dry run says so. What the save writes
   beside the named fields is in the dry run, also when the provider a role is set to isn't on this computer. Where a change has to take another field along (another provider has other models and
   modes, another model may not have the effort), the dry run lists it with its old and new value, and a mode that held an agent back is never lost: the call
   has to name the new one. The app's own saves send the whole record and still replace it. 2026-12-28: an agent changed
   only the model of a role, and its permissions, its daily limit and its prompt limit went back to their defaults, which
   allowed more. The same was so for the settings of Issue triage, the agent of a New action, a merge queue's check and
   labels, and what a task waits for. Guarded by `tests/a-change-keeps-what-it-does-not-name.test.ts`, over every settings
   tool, through the real worker.
