1633. **A failed read is not nothing** (`a-failed-read-is-not-nothing`). Only a file that isn't there means there is none.
   Any other failed read (too many open files, the disk, no access) means it isn't known now: what runs from that file says
   so with the kind of error (never a path or what the file holds), tries again by itself with the usual backoff, and
   nothing is saved over the file meanwhile. So a line whose token can't be read for a moment isn't "off", nobody paired
   is forgotten, redaction that is on isn't taken for off, and a message is never set aside for it, nor a clip
   or a picture given up. While it lasts, each wait is longer than the last, up to a minute. A reader of a file
   something runs from goes through `textIfThere` or `jsonIfThere` (`server/kept-file.ts`), and doesn't keep a failure.
   Who the Assistant is and which host it lives on are read this way too: not known is no reason to start a second one, to
   hand out or drop what waits for another host, or to tell the app that this host has none. What only shows something
   may keep the last it knew.
   2026-12-30: one failed read of the token stopped the Telegram line without a word until the next restart; Slack's had
   the same code. Guarded by `tests/a-failed-read-is-not-nothing.test.ts` and
   `tests/a-failed-read-starts-nothing.test.ts`.
