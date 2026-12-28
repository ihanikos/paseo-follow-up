raw: 34000
gzip: 12200

Writing comments on lines of code, in Files' All view and the review session: choosing lines by hand, keyboard and finger (`client/line-press.ts`), the box with a suggested change, the comment and the reply that wait for the review, "What you wrote last time" (`client/line-notes.tsx`), where a comment's lines are after a push (`shared/line-notes.ts`), what is typed and not added yet (`client/open-words.ts`), the list of what goes out with a verdict, the counts, and the words for all of it. In the client because the diff is drawn there. The worker keeps and sends the comments. Measured over the thread keys, both merged into main: +32,146 raw / +11,646 gzip. The rest is room for other merges.
