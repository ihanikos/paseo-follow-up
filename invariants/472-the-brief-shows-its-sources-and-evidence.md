472. **The brief shows its sources and its evidence** (`the-brief-shows-its-sources-and-evidence`). Today's brief
   names the sources it was built from as marks on its date line, each in the state its read ended in
   (`DailyMessage.reads`, `briefReads` over Settings → Connections' own rows, this build's failures winning); the
   Assistant panel's header row says which sources the Assistant can read now (`BriefSource.live`, the server's own
   health from the same discovery, no new reads), on one line: names while they fit, marks only when they don't,
   then "+N" (`stripFit`); and every item that names an outside thing carries its evidence (the issue, PR or message,
   its source and when) as a link that opens it in one click, never a dead one (`buildDailyMessage`). One face per
   source everywhere (`sourceFace`: a product's Simple Icons mark, else a generic icon by its shape) and one state
   vocabulary (fine shows nothing, amber a sign-in, red a failure, muted off). Connect shows once: the header row's,
   or the footer's only where that row isn't drawn (`connectInFooter`). 2026-12-14, the developer: "make sure I can
   easily know what sources the daily brief is generated from, and also ... what sources are currently live for the
   assistant itself", and "seeing the evidence of the stuff displayed in the morning brief, and having an easy way to
   get to them was really nice too". Guarded by `tests/brief-sources-shown.test.ts` and `tests/native-render.test.ts`.
