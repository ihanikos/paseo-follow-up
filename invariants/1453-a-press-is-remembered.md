1453. **A press on the Assistant's card counts until it is used or ended** (`a-press-is-remembered`, `rememberedPress`). When
   the developer picked a start on a card that holds no plan, the start gate finds that press among their last 20
   messages. It is a convenience: when it isn't clear that it stands, it doesn't count, and the start goes on a card.
   Only the developer's own press counts, never an answer to an option that held a plan (invariant 1449), and never one
   recorded before use was kept (`used`). It approves the issues on the picked label, else the question's only issue, without
   those that the note on the pick says no to or, with several picked, names. A note that names an issue they didn't
   pick leaves the pick unclear. A bare Yes counts only on a question that asks for the start. The claim reads the
   chat anew, right before the start is recorded, and each check takes what they said last and their earlier presses
   from one read of it (`chatNow`). The new agent gets the note of every press the start stands on, looked up by the
   gate's own key, and never unrelated words since (`notesFor`). A
   plain refusal in any clause, typed words that name the issue without asking for its start, or another card that offered the same
   start and got another pick or was dismissed ends it, and a plan they approved with a note ends the same way; the
   refusal quotes what ended it. An answer about a detail ends nothing. Later words of theirs in
   another script can't be read here, so they leave the press unclear, and the start goes on a card (2026-12-28: a press followed by "no, leave it" in
   Hebrew still started the work; "when it isn't clear that it still stands, it doesn't count"). What was started on a press is kept on its
   question, so it starts an issue once. A start that has no record here (on another host) and was cut off by a restart
   counts as made: the Assistant hears that nobody knows, and looks before it asks again. A pick that named no issue
   stands for one start, only while it is their newest message. Guarded by `tests/one-press-remembered.test.ts`,
   `tests/one-press-its-own-note.test.ts` and `tests/one-press-still-stands.test.ts`.
