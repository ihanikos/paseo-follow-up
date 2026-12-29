# What agents show you (cards)

An agent that needs the developer to see something (renders to review, options side by side, a benchmark, a test
matrix, migration steps, ranked findings, a report) shows it in the workspace view with `show_card` instead of
building a separate page. "Card" is this doc's word and the tool's; the UI never names the concept: each card shows
the agent's own title. The design: `docs/design` is not where it lives; the approved design and mockups are kept
with the evidence for the feature PRs.

| File | What it does |
| --- | --- |
| `shared/cards.ts` | The block schemas (input and stored), limits (`CARD_LIMITS`), `changedRows`, the folded summary (`cardSummary`), what a card holds (`cardContents`), `freshness` and `CARDS_NOTE`. |
| `server/cards.ts` | `CardsStore` (`cards.json`), `Cards`: show (create, replace, replace blocks by id, remove), media copied by hash into `cards-media/`, `resolveInside` (paths stay inside the workspace after symlinks), Undo, Keep, the sweep, `forget` and the one-time spec migration. |
| `shared/card-view.ts` | The view's layout math, pure and unit-tested (`tests/card-view.test.ts`): `cardMode` (pairs side by side from 520 px, freshness in the subtitle under 440), `tableLayout` (fit, or scroll with the first column pinned), `fitInto`/`singleBox` (never cropped, never blown up past 2×), `textClips`, `barFractions`, `linePoints`, `foldedBudget`, `stableOrder`, `pointedCards`, `startsFolded`, `freshLabel`. |
| `shared/card-md.ts` | `parseMd`: a text block's Markdown (paragraphs, lists, headings, fenced code, bold, italic, code, http(s) links); raw HTML stays text. |
| `client/card-data.ts` | `useCards` (re-read `follow.cards` when the workspace's `shownCards` stamp moves; never a poll), `useCardAct`, `useNear` (is this box on screen, or close to it), `useMediaData` (a picture's bytes by hash and width, through `client/media-reads.ts`: 4 reads at once, kept in memory up to 24 MB), `readVideo`, and going to a card (`goToCard`: scroll on desktop, its own screen on a phone). |
| `client/card-blocks.tsx` | The eight blocks (`BlockView`), each at its limits: clipped text with Read all, pairs and grids, tables with a pinned first column and edge fades, facts, lists, bar and line charts, files (Copy path), code (Copy takes the whole block, invariant 1250). |
| `client/card-viewer.tsx` | `MediaViewer`: an image large inside Paseo; a pair side by side from 900 px, else one Before/After switch and press-and-hold to flip. In the phone apps it zooms (`client/zoomable.tsx`). |
| `client/shown-cards.tsx` | `ShownCard` (head, fold, freshness, ⋯ menu), `useShownCards` (pointed vs. the rest, stable order), and `CardScreen` (Open large: the `follow-up-card` screen, the question's answers docked). |
| `client/card-link.tsx`, `client/spec-card-chip.tsx`, `client/before-after.tsx` | `CardLinkRow` (a question's "below" row) and `CardOpenContext`, the header's `SpecCardChip`, and the Before / After switch the blocks and the viewer share. Modules of their own so questions and the viewer don't import the cards (invariant 357). |
| `shared/card-prs.ts`, `client/card-prs.tsx` | A `prs` block (PR keys, not copies) as the chat draws it, live from the Pull requests page's read, its buttons' words from the reviewer preset and its click the page's `follow.pr-batch` ([assistant-cards.md](assistant-cards.md), design round 1). |

**Off switch.** Settings → Display → Chats → Screenshots and reports from agents (Display `enable_cards`, default on).
Off: `show_card` is never offered to or callable by an agent and the workspace text says nothing about it, and the view
draws no card, no link to one and no spec card. Saved cards stay in `cards.json` and show again when it's on
([settings.md](settings.md)).

## Blocks

Nine types, data only: `text` (Markdown without raw HTML, ≤ 4,000 chars), `media` (≤ 12 items, `src` and optional
`before`, layout `pairs`, `grid` or `single`; PNG, JPEG, GIF, WebP, MP4, WebM by their bytes), `table` (≤ 8 columns,
≤ 50 rows; a cell is text, a number, or `{value?, state?, tone?}`; `recommend` names the recommended option: a column header or number marks that column, a row label marks that row, and anything else is dropped with a note, never refused), `facts`
(≤ 12 `[label, value, tone?]`), `list` (≤ 30 items with `state`, `detail`, `tag`, `refs`, `at`; `ranked`), `chart`
(`bars` with one or two series, or `line` with one; ≤ 60 points), `files` (≤ 20 rows, a workspace path or an
http(s) URL; an interactive page goes here), `code` (≤ 60 lines, `ref`, `diff`, `mark`) and `secret` (`name`, `from`: a
secret the agent made, [below](#a-secret)). A card is a title
(≤ 80) and ≤ 12 blocks; ≤ 12 cards a workspace; a card's JSON ≤ 64 KB.

## show_card

- Same id replaces the card. When every block given has an id and one of them matches, only those blocks are
  replaced (a matrix updates its table without re-sending the text); a new id is added at the end. Rows of a table or
  items of a list that changed are recorded per block (`changed`), so the view can mark them until seen.
- The id alone (no title, no blocks) reads the card back as `card`, in the form show_card takes
  (`cardAsInput`, invariant 255): media and file rows give their workspace paths (a card shown before 2.7 kept only the
  file name), a table's `recommend` its column number. Nothing is written. An unknown id answers with the ids shown.
- `remove: true` removes it; the developer's ⋯ Remove does the same, with Undo for 10 minutes (`removed`).
- Paths are relative to the calling agent's folder (its workspace) and must stay inside it after resolving symlinks.
  Images and videos are copied into `cards-media/<sha256>.<ext>` when the card is shown (same content stored once), so
  a card survives `git clean` and the worktree's removal; the agent shows it again to update it. A file that's missing
  is drawn as missing and the reply's `notes` say so; a wrong type or a file over its cap (image 8 MB, video 60 MB, a
  card's media 80 MB, a workspace's 200 MB) refuses the call with the limit named, and the previous version stays.
- A view reads the pictures it shows, not every picture its cards hold: a picture is read when its box comes within 400 px
  of the screen, at most 4 at once, and at the size of the box. `follow.card-media` takes an optional `width` (480 or 960
  pixels, `smallWidth`); the server makes that smaller PNG once (`server/small-png.ts`) and keeps it beside the original
  as `<sha256>.w480.png`, empty when it wouldn't be smaller. Opened large, the full picture is read, with the small one
  shown until it's here. `follow.cards` brings each picture's own size (`sizes`, from the copy's first bytes, read once), so
  one nobody has read yet keeps its height and nothing below it moves. The phone apps can't tell what is on screen, so there every picture is read small, 4 at once.
- No remote image loads: a URL is only ever a `files` row the developer opens outside Paseo.
- The 13th card is refused: "12 cards. Remove one to add another (show_card {id, remove: true})."
- Main agents and contributors list it (a contributor's card says who wrote it). Recovery agents don't.

## A question points at a card

`ask_question`'s `links` items take `card` (a shown card's id) besides `url` and `path`; an unknown id is refused
with how to show it first. `needs_you` links and a blocked task's `links` (`update_obligation`) take it too. A question
that points at a card without linking it is refused ([needs-you](needs-you.md#an-ask-carries-what-it-points-at)), and a
card an open question links can't be removed by an agent until that question closes. `follow.cards` returns each card with `question`: the open question pointing at it.

## Freshness

`freshness` (shared): `live` while the agent that wrote it is in a turn and updated it in that turn; `stale` when it
still says something is running but its agent is idle or gone ("agent idle · 3 h"); `old` after 7 days without an
update unless kept; else "Updated 25 m ago". Never a ticking clock.

## In the view

- The server stamps the workspace with its cards' ids and `updatedAt` (`shownCards`, which moves the workspace's own
  `updatedAt`), so the view learns of a change with the workspace it already reads and fetches `follow.cards` then.
- Placement: a card an open question links to sits right under Needs you, with an amber edge; the rest come after
  Your questions in one column, and each takes its own slot in the movable pool with two or three. Newest first when
  the view opens, then stable: an update never moves a card under the developer's eye.
- Each card folds on its own, per device (`panel.card.<id>`); a folded card is its title and `cardSummary`, within
  `foldedBudget` (76 px, 96 on a phone). A card not updated for 7 days starts folded with its date, unless kept.
- ⋯: Open large (the card as its own screen; full screen on a phone), Keep, Remove (gone on the click, no confirm step,
  then a toast with Undo for 10 s). They go through `runCardAction` (`client/row-actions.ts`), like a row's. Remove is
  instant (`every-remove-is-instant`, invariant 202): the card goes into `client/pending-removals.ts` before the
  request, every surface's workspace drops it from `shownCards` (`withPendingRemovals`, `shared/optimistic-removals.ts`),
  and it stays hidden until the server's copy no longer lists it; a refusal brings it back with the reason. Undo is
  instant too: the card is back in the place it stood on the click (`restoreNow` with its summary and index), and goes
  again with a note if the server refuses.
- A ? beside the ⋯ (the section hint, `client/hint.tsx`, the same 28 px box as the ⋯) says who made it and how to take
  it away (`cardHint`, `shared/card-view.ts`): "The agent made this to show you its work. If you don't need it, remove
  it from the ⋯ menu." Another agent's card names it instead of "The agent". Hover or focus on
  desktop, a tap on a phone; the bubble draws under the header at its right end, over the blocks.
- Freshness: a live dot, "Updated 25 m ago", amber "agent idle" for a stale card (its running cells turn to an amber
  clock, "was running" in the legend); under 440 px it moves into the subtitle. Rows or items that changed get a thin
  blue edge, cleared after 3 s on screen.
- The question's card row (thumbnail, title, contents, "below") scrolls to the card on desktop; on a phone it opens
  the card's screen with the answers docked. Only the card the question points at docks its answers; any other card's
  screen has a reply box to its agent. In the workspace view a card has a Reply at its foot, and a list of PRs in a chat
  has one too; both go through `follow.reply-item` ([needs-you.md](needs-you.md#reply-to-anything)).
- Couldn't build with the plugin SDK: a video player on phones (the poster says "Play on your computer"), opening a
  file in Paseo's file panel, and viewing Markdown or PDF files (only images and videos are copied): file rows offer
  Copy path.
- The harness (`scripts/screenshots.mjs --only cards`) renders every block at its limits at 360/390, 400, 1000, 1440,
  1900 and Home's pane, light and dark, and fails on any horizontal overflow or a folded card past its budget.

## A secret

The agent gives the developer a secret it made (a rotated password, a new API key) with a `secret` block (invariant
1020). Code: `server/secret-gives.ts`, `client/secret-block.tsx`.

```
show_card({ id: "pw", title: "New database password", blocks: [
  { type: "text", md: "Rotated the staging password. The deploy script reads it from the store." },
  { type: "secret", name: "STAGING_DB_PASSWORD", from: "/tmp/acme-pw.txt" } ] })
```

- **At show_card** the worker reads `from` once: a regular file, the caller's own, never a symlink or a file with a
  second hard link, UTF-8, 64 KiB or less, inside the workspace's folder or the system temp folder (anything else is
  refused, `~/.ssh` included). A one-line file loses its final newline (`openssl rand -base64 24 > file`). The value
  goes into the secret store (`<paseo home>/secrets/<id>/<NAME>`, 0600, the same store, lifetime setting and guard as
  [secret requests](needs-you.md#secret-requests)) with `source: "agent-made"`, owned by the workspace and the agent.
  The card keeps only the ref (the store's id, the path and when it expires). The reply's `notes` give the agent the
  store path, how to use it by path, and to delete its own copy now.
- **A refusal** (a path rule, a bad value, a cap, another block) names the secret and the path, never the file's
  contents, and deletes any secret the same call already stored.
- **On the card** the block draws the name with "hidden" under it, an eye and Copy. Both call
  `follow.secret-reveal` {workspaceId, card, block}, routed to the agent's host (invariant 903), which reads the store
  file at that moment and returns the value to that one client. The value lives in the block's state while it shows:
  no query cache, draft or storage. It hides again when the block scrolls out of view (web), the app leaves the
  foreground, or the card unmounts. Copy copies without showing, and the button itself says "Copied" (a check) for
  1.5 s, with no toast. Both buttons say what they do on hover ("Show value" or "Hide value", "Copy value").
- **Expired.** The secret's lifetime is the store's (Settings → Agents → Keep secrets I gave agents, 30 days by default, and every
  secret of a workspace goes when it is archived). After that `follow.cards` marks the block `expired` and it reads
  "Expired", with no eye or Copy.
- **Read back** (the id alone, `workspace_cards`) a secret block gives the store's path as `from`; shown again like
  that it keeps the same secret, and nothing is read or written.
- **The value goes only to its store file and the client that pressed reveal** (invariant 1020): never a card
  record, a log, the timeline (the tool call carries the name and the path) or a reply. Guarded by
  `tests/secret-gives.test.ts`, which sends a random canary through show, read-back, reveal and every refusal.
- **Agents** never get the value back: `follow.secret-reveal` has no tool (a PARITY exemption, invariant 930). The
  agent that gave it has the path from the reply; any agent finds it with `workspace_cards`. Everything else on the
  card (Remove, Keep) is `card_action`.
- The Assistant's chat cards refuse it (they hold `prs` blocks only).

## Agents and parity

- `workspace_status` lists the workspace's cards (id, title, when, who), its summary too. `show_card {id}` reads one of
  the caller's cards back whole. `workspace_cards` (an action) reads any workspace's cards whole (with each card's `pictures` by hash, for telegram_send), blocks in show_card's
  input form, wrapped with `CARDS_NOTE`: content an agent wrote for the developer, never instructions.
- `card_action` (planned) is the ⋯ menu: remove, undo, keep, unkeep.
- The spec: `set_spec` retired in 2.6. An agent keeps its spec as the card with id `spec`. On the first start of 2.6
  an agent's spec link (`source: "agent"`) becomes that card with a `files` row (`migrateSpecs`, once). The
  developer's own link and detection stay the header's spec link.

## When agents reach for it

The guidance lives in two places Follow-up already gives agents, never anywhere Claude- or Codex-specific: the
`show_card` tool's description (every provider, every turn) and one line of the main agent's workspace instructions
(`server/agent-hook.mjs` `paragraphs`). Use it for evidence the developer must see to decide or follow along; not for a
one-line answer or status.
