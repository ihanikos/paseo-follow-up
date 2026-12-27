1302. **The connect card ticks itself** (`the-connect-card-ticks-itself`). One card connects the developer's tools, the
   same in the Assistant's chat and in Settings → Connections, and what it starts it finishes: after Connect the row waits
   and turns green once a test read of the new server answers. It never asks for "I signed in"; only a sign-in through
   MCP Proxy whose last page didn't load has a field for that page's address (1306). It
   offers Connect only where that connection would show up here (Claude Code signed in with a claude.ai account, and no
   MCP endpoint or mcpproxy in front), says once that a claude.ai connection works only for their Claude agents, and
   lists no server that is no source. Without a way to connect it says what to do. The Assistant is told in
   Follow-up's own words, drawn as a quiet line, never as if the developer typed them. In Settings the card is one line
   once all three are connected. It looks again only while a row waits and the card is on screen, at most every
   `LOOK_MS`, for `CONNECT_WAIT_MS`; with no card on screen nothing runs. 2026-12-23, Tom picked claude.ai first with
   nothing to install, and: "let the user know it works only for his claude". Guarded by `tests/connect-tools.test.ts`.
