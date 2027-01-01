1272. **A card answer is the developer's** (`a-card-answer-is-the-developers`). Every answer Follow-up delivers says who gave
   it: the queue item's `by` is `developer` or `agent:<id>` (`answeredBy`, `shared/actor.ts`), and `NewQueueItem` doesn't
   compile without it, so the ledger never reads the developer's pick as Follow-up's own send. An answer another agent
   gave never shares a message with the developer's, and the new-workspace gate reads only the answers a
   message starts with, up to the first part that is anything else or that another agent signed, so an answer quoted in
   a report approves nothing, as a batch or an automatic send approves nothing. An answer to one decision is
   no reply to the card's others, so the turn-end check doesn't ask about them. Words inside an answer are never read as
   Follow-up's own lines: a line of the developer's note that looks like one (`---`, an answer's head, another agent's
   byline) goes out quoted (`answerWords`, `shared/questions.ts`) and the parsers take the mark off again. The new
   agent gets the note of the decision that started it, never a skipped one's (`decisionStart`, `shared/overseer.ts`). When an
   ordinary agent calls `start_workspace` (`any-agent-starts-a-workspace`), what they type on a question without options
   reads like their words in the chat: a typed "yes" counts only when the question asks for the start or the answer says
   "in a new workspace", any word in it that may put a condition on the start or refuse something leaves it a card, and an answer that keeps the work here ("no new workspace", "do it here"), typed or picked,
   never does. For the Assistant typed words are a quote like any other (`a-true-quote-starts-it`). 2026-12-23, on 2.10.1: the developer
   approved a start on one decision of the Assistant's card, and `start_workspace` answered that their latest message
   didn't ask for one. Guarded by `tests/a-card-answer-is-the-developers.test.ts`, from the card to the gate.
