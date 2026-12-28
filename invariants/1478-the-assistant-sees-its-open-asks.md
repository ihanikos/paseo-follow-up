1478. **The Assistant sees its open asks** (`the-assistant-sees-its-open-asks`).
   Every turn of the Assistant opens with its open asks as the developer sees them under "Asks you": number, title and
   age, every one of them, before the digest and also without one. One source: the worker keeps `assistant-asks.json`
   (`Overseer.writeAsks`) from `assistantAsks` and `assistantAlerts`, which feed the card too, and the UserPromptSubmit
   hook says it (`assistantAsksText`). It is written when an ask changes, at a turn's start and on the 10-minute check,
   one write at a time from the newest state. A put-off ask is kept with the time it is due and a row with the time it
   ends, so the hook judges both when it reads and never waits for a write. A list kept for another agent isn't said.
   Before, only workspace agents heard their open asks (invariant 995), so the Assistant's own stayed open after the
   developer had answered them in its chat. Guarded by `tests/assistant-sees-its-asks.test.ts`.
