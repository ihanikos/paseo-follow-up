1484. **The Assistant merges, posts, closes and archives on the developer's own words** (`the-assistant-acts-on-their-word`,
   `server/their-word.ts`, `server/their-word-gate.ts`, `server/held-acts.ts`). When Follow-up's own tools would merge, approve, review, reply,
   close an issue, archive or file a report for the Assistant, the worker reads the chat itself right before it: only an instruction
   from the developer, since the Assistant's last finished answer, with the act's own verb and the name of what it is
   about counts, in a sentence whose every part can be read, in a message that says nothing else. A quote, a forwarded message, another agent's words and a picked option don't, nor does a note beside a pick, which can only take back (what they type under Something else or on a question without options does), and a later no, or
   anything after it that isn't known to be harmless, takes it back. Each message allows each act on each target once, saved in one write before anything runs. When one target of a
   call isn't covered, or the chat can't be read, nothing runs and one card in Needs you opens what it is about and says
   which and why; it closes by itself once all of it is over, and a second try finds it. A call that does none of it only because of what was read just then
   is held to that, or doesn't run and says why. A label merges when it is the queue's, or when its own name or description
   says so. Every tool, batch action, review step and issue decision is on
   the list in `server/held-acts.ts`, so a new one is put there. 2026-12-27, the
   order: it "merges and archives only when you say so", and "a refusal always comes back as a card". Guarded by
   `tests/their-word-rule.test.ts`, `tests/their-word-gate.test.ts`, `tests/their-word-reads.test.ts`
   and `tests/their-word-list.test.ts`.
