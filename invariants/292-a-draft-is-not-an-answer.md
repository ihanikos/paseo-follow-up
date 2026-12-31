292. **A draft is not an answer** (`a-draft-is-not-an-answer`). Copy and Put in chat only move the answer's text into
   the clipboard or the agent's message box; they record nothing (`follow.answer-question` takes only `send` and
   `resend`), so the question stays open on every surface (the chat's card, Home, the side panel, the sidebar, the
   badge, Catch up, `inbox_list`). A message the developer sends settles it as a pick (invariant 280) when a line
   starts with `Follow-up answer Qn (` and still names one answer: a letter alone or with that option's own label,
   "Something else" with words, or a question without options' words; the note and any words around it are read as
   sent (`chatPick`, `answeredInChat`). It settles at the turn's start (`BriefHost.sentByDeveloper`) and at its end
   (`settlePicks` on the turn's items, before the finished card is written, so a snooze the answer ends isn't kept), both only from a message of theirs (`only-their-message-counts`); an unrelated or ambiguous message leaves it open for the agent's `record_answer`. While the
   text really sits in the composer the chat's card shows a quiet "In <agent>'s message box, not sent yet" line,
   read live and never stored. The one-time repair `drop-unsent-answers` drops answers stored as `copied` or
   `in-chat` before 2.7. Supersedes invariant 20's waiting-to-be-sent part. The message that
   settles it also seals the card's row (invariant 392) and its turn ends with a newer card, so the chat reads how the
   card ended from its questions (`shownBrief`): the pick ("You picked B · …", never "You replied", which is the card's
   Reply) and the answer's time, from a whole question or a lite list's link-form one (`settledQuestions` carries the
   answer's `at`). 2026-12-17: the put-in-chat scene's sent card read "You replied" with its age in the corner. 2026-12-06: the developer pressed Put in
   the message box on option A; the card at once read "In your message box · not sent yet" with A ticked as their
   answer, and stayed so after they deleted the text. Guarded by `tests/put-in-box-is-a-draft.test.ts`, `tests/chat-pick-keeps-the-pick.test.ts`,
   `tests/optimistic-answers.test.ts`, `tests/answer-status.test.ts` and `INVARIANTS`.
