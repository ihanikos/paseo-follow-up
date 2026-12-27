1453. **A press on the Assistant's card counts until it is used or taken back** (`a-press-is-remembered`, `rememberedPress`). When
   the developer picked a start on a card that holds no plan, the start gate finds that press among their last 20
   messages, whatever they said in between. It approves only the issues that card named, and only the developer's own
   press counts; an answer to an option that held a plan never does (invariant 1449). A later "not now", Skip or "not
   ACME-14" takes it back, and a plan they approved with a note is taken back the same way. What was started on a press
   is kept on its question, so it starts an issue once. A start that has no record here (on another host) and was cut off by a
   restart counts as made: the Assistant hears that nobody knows, and looks before it asks again. A pick that named no issue stands for one start, and once they
   said something else since, only for work without an issue: for an issue it never named, the Assistant asks again.
   Guarded by `tests/one-press-remembered.test.ts`.
