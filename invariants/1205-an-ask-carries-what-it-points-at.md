1205. **An ask carries what it points at.** (`an-ask-carries-what-it-points-at`) An item in Needs you holds what the
   developer needs to act on it, or a link that opens it. An ask whose words point outside it ("the card above", "text
   in chat", "the message I wrote") with nothing linked is refused before anything is recorded:
   - **Every way in**: `ask_question`, `needs_you` of every kind but done, and a new ask an agent writes on a blocked
     task. One rule, `linksFor` (`shared/points-at.ts`).
   - **One extra call at most.** The refusal gives the exact `links` to pass and the cards shown now; `links: []` says
     the words mean something else and always goes through. An ask that names a shown card gets it linked, and one
     that replaces a question keeps that question's links. A `needs_you` that folds into an open question or a task's
     card is that card, so its words are never refused (`needsYouLinks`).
   - **Every kind of ask can link a card**, and its card draws it: a question, a blocked task, an Action or a Review.
     Telegram names a linked card that has no pictures; Slack, which sends none, names every linked card.
   - **What is linked stays.** No agent removes a card an open question, or the main agent's open ask, links, from the call
     that asked on (`cardHeld`); a new picture at a
     path an open question shows gets a card of its own. The developer can remove any card.
   2026-12-22, the developer, on a question about a card it didn't link: "you have no reference to that"; and on an
   action whose text was only in the chat: "put everything in the needs you item or a custom card or reference / link
   explicitly to somewhere". Guarded by `tests/ask-carries-what-it-points-at.test.ts` and
   `tests/ask-links-reach-the-card.test.ts`.
