1650. **A card shows what was asked last** (`a-card-shows-what-was-asked-last`, `saysOtherwise` in `server/questions.ts`). The
   developer never decides on facts the agent has replaced. A question that reads like an open one is that one, and what it
   says otherwise (its text, options, what they lead to, the recommendation, the background) is never dropped unsaid:
   - **With `replaces` naming that card**, on `needs_you` as on `ask_question`, the old card closes and one with the new
     facts opens, also when every word of the question is the same. A second `needs_you` in one turn does it for what the
     first one made. What the call leaves out comes along: its task, its PR, why it is big, "put off until", the background,
     what an option leads to, and the text to send, until `text: ""` takes it off.
   - **Without it** the card stays, and the reply names what it still shows and the call that changes it. A repeat is often
     only put in other words, and a new card each turn would call the developer each time.
   - What a repeat leaves out is no change, and the very same ask again is that card, `replaces` or not.
   - A dismissed question named in `replaces` is asked again; it stays dismissed otherwise. An open card always comes before a
     dismissed one, so replacing it never leaves the developer without either.
   2026-12-29: `needs_you` with `replaces` and the same question kept the old card with its old options and background, and
   said nothing. Guarded by `tests/a-card-shows-what-was-asked-last.test.ts`.
