1546. **A paragraph reads by its letters** (`a-paragraph-reads-by-its-letters`, `shared/text-direction.ts`). In the text agents and the
   developer write, a paragraph with at least 30% Hebrew or Arabic letters reads right to left, also when it starts with an
   English word; code and paths don't count, and code keeps its own order. A list, a quote and a table take one direction as
   a whole, so the markers, the bar and the first column stand on one side. An answer option's label
   and consequence start on one side too, the one both read from together; its letter stays on the left. A text without such letters gets no style of
   ours. 2026-12-28: a Hebrew question that began with an English word came out in pieces, as the browser goes by the first
   letter. Guarded by `tests/text-direction.test.ts`; the scene is `rtl-text`.
