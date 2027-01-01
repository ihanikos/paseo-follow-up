raw: 82
gzip: 264

With a second host, each copy of Follow-up on the page now draws and keeps only its own host's rows. The page has to know
for sure which copy belongs to which host (an older copy is asked once), take back rows that were drawn from another
host's saved list, and bring a row back with a message when Read or Later can't be done. All of that happens on the page,
before the host has answered, so it can't move to the server.

The same code packs to 1,532 to 1,535 bytes gzip, depending on the code beside it, so the gzip number has ten bytes of room.
