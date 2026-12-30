1453. **A press on the Assistant's card counts until it is used** (`a-press-is-remembered`, `pressFor`). When the developer
   picked a start on a card that holds no plan, that press covers a start of the issues on the picked label, else of the question's
   only issue, whatever they wrote since: whether it still stands is the Assistant's to read. The newest answer on that card
   is the one that counts, so "Not now" after a press means no. Only the developer's own press counts, never an answer to an option that held a plan
   (invariant 1449), and never one recorded before use was kept (`used`). A question about several issues with a label that
   names none approves none, and a bare Yes counts only on a question that asks for the start. What they typed beside the pick goes to the new agent. What
   was started on a press is kept on its question, so it starts an issue once. A start that has no record here (on another
   host) and was cut off by a restart counts as made: the Assistant hears that nobody knows, and looks before it asks
   again. A pick that named no issue stands for one start, only while it is their newest message. Guarded by
   `tests/one-press-remembered.test.ts`, `tests/one-press-its-own-note.test.ts` and `tests/one-press-still-stands.test.ts`.
