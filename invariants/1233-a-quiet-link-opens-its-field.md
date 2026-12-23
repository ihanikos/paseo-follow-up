1233. **A quiet link opens its field.** (`a-quiet-link-opens-its-field`) Every quiet link on a card that answers an ask (Add
   note, Reply) opens one field with the caret in it, on every surface, and the words typed there reach the agent. A
   card answered by Done alone has one, Reply; Done itself goes alone, and so does its Retry, so words or images in a
   closed Reply never go along unseen, and they stay in its draft until Done lands. While the turn-end card's Reply is
   open it has no Done: Cancel closes the Reply and brings Done back. The question block has no Cancel: with Reply open
   it lists Done as an option, a pick that sends nothing until Send. 2026-12-22, the developer on a Done card with Add note and Reply instead: "why do we have a "add note"
   on these? together with reply seems unnecessary, also it just doesn't work lol". Add note picked Done with the note
   open, but the note is drawn inside an option's row and a Done card draws none, so the press only removed the link; the
   tests matched the link in the source and passed. Guarded by `tests/quiet-links-open-a-field.test.ts`, which presses
   every quiet link on every kind of card and reads what was sent.
