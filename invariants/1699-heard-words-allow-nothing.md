1699. **Heard words allow nothing** (`heard-words-allow-nothing`). A message a plugin marks as spoken (`heardWords`, docs/ai-roles.md) is the
   developer's, but by itself it allows no step and no start, and it answers, closes and replaces no ask, whatever its message id is. A no in it
   still takes back. `record_answer` refuses while all they said since the ask was heard, or when the chat can't be read. An answer the
   Assistant passes on counts as theirs only when what it is answering holds words of theirs that count and none that were heard, on
   this host and on another one. When the Assistant's chat can't be read, twice, what it passes on says that it is the Assistant's and
   that nobody could check who wrote it, and no reader takes it for the developer's words (`UNCHECKED_PREFIX`). The mark is read in one place and only ever takes rights away. A message's own id says whose it is, never
   one in its text: a prompt that holds several messages allows nothing, and a no in one of them still takes back (tests/heard-words-allow-nothing.test.ts, tests/heard-words-worker.test.ts).
