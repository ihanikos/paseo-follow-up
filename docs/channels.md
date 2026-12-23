# Channels: outside chat lines into the Assistant

A channel is a chat line to the Assistant from outside Paseo. The developer writes there, the Assistant gets the
message marked with its channel, and it answers there through a tool. Telegram is the first channel, Slack the second. Everything
channel-neutral lives in `shared/channel.ts` (`CHANNELS`, `TransportStatus`, `backoffMs`). Each channel adds its own
transport files and nothing else, so another channel fits later without new concepts.

## Telegram

### Transport

- **Outbound only.** Follow-up calls the Bot API over HTTPS (`server/telegram-api.ts`: `getMe`, `getUpdates`,
  `sendMessage`). Messages come in through long polling. There is no webhook, no listening port and no tunnel.
- **One poller per worker** (`server/telegram-poller.ts`, `TelegramPoller`). At most one `getUpdates` request is open
  at a time, however many agents or windows there are. With no token nothing runs: no request and no timer, until
  `wake()`.
- **Nothing lost, nothing twice.** Each poll's updates are written first to a journal, `telegram/inbox.json`
  (atomic, deduped by `update_id`). Only then does the offset (`telegram/offset.json`) move past them. The journal
  drains in order: each update goes to the handler and is marked done once the handler returns. A throw or a crash
  leaves it pending, and it's tried again with backoff and on the next start. After `MAX_TRIES` failures it's set
  aside as failed (kept, counted and logged), so one bad message never blocks the rest. An update Telegram sends
  twice or late is recognised by its id (the last `DONE_KEPT` done ids are kept) and handled once. Stopping waits
  `STOP_WAIT_MS` at most for the update in hand. Both files key their content by a one-way hash of the token
  (`botKey`), because update ids are per bot.
- **Backoff.** A failed request waits 1 s, doubling up to 60 s with jitter. Telegram's 429 `retry_after` wins when
  it is longer. A 409 (another poller or a webhook holds the bot) is `conflict` and waits the maximum. A 401/404
  (the token is wrong or revoked) is `unauthorized`: polling stops until the token changes.
- **The token never leaves the API module.** It is part of every request URL (`/bot<token>/...`), so every error,
  log line and status goes through `redact`. A network failure, a timeout or an API error never carries it
  (tests/telegram-poller.test.ts forces each one).

### The token

The developer attaches the bot token with Attach Secrets (`TELEGRAM_BOT_TOKEN`), and Connect (`follow.telegram-act` `connect`) gets that file's path. Attach Secrets deletes its file after a day, so the worker reads it once:
only a regular, token-shaped file under `$PASEO_HOME/secrets`, never a link out of that folder. It checks the token
with Telegram (`getMe`, which must be a bot) and keeps its own copy at `telegram/token`, mode 0600
(`server/telegram.ts`, `TelegramChannel`).

- Only `server/telegram.ts` and the poller read the copy. No RPC, tool, status, log line or error carries it.
  Settings show only whether a bot is connected and its @username.
- The copy stays out of settings sync, workspace transfer bundles and Report an issue's diagnostics. None of them
  reads `telegram/` (tests/telegram-pairing.test.ts guards it).
- Disconnect (`follow.telegram-act` `disconnect`) deletes the copy, the offset, the journal and pairing. Connecting another
  bot replaces the copy and resets pairing (the same bot again keeps it).

### Pairing

Only paired people reach the Assistant. Pair (`follow.telegram-act` `pair`) makes a one-time code: 6 characters from an
alphabet without look-alikes, valid 10 minutes (`CODE_TTL_MS`), voided after 5 wrong tries over all senders
(`CODE_TRIES`), kept in `pairing.json` as a hash and on screen only while it's open. Pair's result carries `pairing.say`,
what to tell the developer word for word: tap `https://t.me/<bot>?start=<code>` then Start (Telegram shows only
"/start" in the chat but sends the code), or send the code itself. Whoever sends it in a private chat is paired.

The bot guides whoever is pairing (`botText` in `server/telegram-text.ts`, worker-only, so never in the client bundle): "Paired." with what works
now (and what 👀 and 👍 mean, while reactions are on); a wrong code with the tries left; a code used up, expired or not
expected, each with how to get a new one; and to someone not paired who wrote without a code, what to send. It answers
someone not paired only while a code is open or nobody is paired yet: a bot in use never explains itself to strangers.
Its hints (what to send, a code used up, expired or not expected) go at most once per chat every 5 minutes
(`HINT_EVERY_MS`). A wrong code's answer isn't throttled, so the tries left always show: it can only come while a code
is open, at most 5 times per code. These answers go through the redaction rules like every text the line sends, and
only through the bot that got the message. A paired person who sends `/start` or the code again
hears "Already connected". Groups and other bots are never answered. Everything that didn't pair is counted. Unpair
(`unpair`) removes one person or everyone.

**Consumed (invariant 1021).** An update the pairing step handles, whatever came of it, never reaches the Assistant: its
id is saved as consumed in the same write as its effect (`pairing.json`), so the poller's replay or retry of it does
nothing. The code that just paired someone stays known for an hour: the link paired them, and the code they typed
after it is consumed too (beta.9 forwarded it to the Assistant).

### Settings and tools

`follow.telegram-status` (`telegram_status`) reads the channel. `follow.telegram-act` (`telegram_act`, planned) runs the
same handler as each button: `connect` (it takes the secret's path, and the agent never reads the file), `pair`,
`unpair`, `disconnect`, `redaction`, `reactions` (`enable_reactions`: the bot's 👀 ✍ 👍 on messages, on by default) and
`questions` (`enable_questions`: every open question goes to Telegram while the developer is on it, off by default; see
[Decisions](#decisions)).

### Voice notes

A voice note becomes text through the same engine as Follow-up's dictation boxes: the paseo-dictation plugin's engine
socket (`server/dictation-engine.ts`, invariant 482). The developer's model, cloud key and saved vocabulary apply,
and a part the cloud returns empty falls back to the local model there (`server/telegram-voice.ts`,
`transcribeVoice`, `engineTranscriber`; the recording's source is `follow-up-telegram`).

- **Decoding.** Telegram sends OGG/Opus, and the engine takes 16 kHz PCM16 parts. Follow-up demuxes the Ogg itself
  (`server/ogg-demux.ts`: streaming, CRC-checked, first logical stream only, OpusHead read first) and decodes with
  `opus-decoder` (libopus in WASM, MIT), straight to 16 kHz. It's Follow-up's one runtime dependency
  (THIRD_PARTY_NOTICES.md). `ogg-opus-decoder` was turned down because its Ogg parser, `codec-parser`, is LGPL.
- **Streamed.** The note downloads (`getFile`, then the file's path) and decodes packet by packet as bytes arrive.
  Samples go into the dictation kit's `ChunkCutter` half a second at a time and leave as 6-10 s parts cut at pauses.
  A note of any length holds about one part in memory, never its whole PCM or its whole file (a 20-minute note
  stays under 25 MB in tests/telegram-voice.test.ts). Telegram serves files up to 20 MB (`VOICE_MAX_BYTES`), about
  80 minutes of voice.
- **Resident only while used.** The decoder module is run on the first voice note. One decoder
  (`DecoderPool`) serves note after note, one at a time and reset between notes, and is freed after
  `DECODER_IDLE_MS` (60 s) with nothing to decode, so no WASM memory sits between notes.
- **Unreadable notes.** A file that isn't OGG/Opus, is damaged, or holds no audio raises `UnreadableVoice`
  ("Couldn't read that voice note"). Its engine recording is cancelled. It's an answer, not a retry: the developer
  is told, and the update leaves the journal.

### The decoder dependency

`opus-decoder` is Follow-up's first runtime dependency. Paseo installs a plugin from npm by writing an installation
`package.json` that names the plugin as a dependency and running `npm install --omit=dev --ignore-scripts`
(`acquireNpm` in Paseo's server), so the decoder is installed next to the package and resolves from it.
`paseo plugin install <folder>` runs no npm install, so the checks that install the unpacked tarball link the runtime
dependencies in first (`scripts/plugin-deps.mjs`). `scripts/check-voice-install.mjs` (in `npm run test:install`)
serves the packed tarball from a local registry and installs it with Paseo's exact npm flags, checks the installed tree
is the pinned one, and decodes a fake voice note with the installed copy.

The tree is pinned. The package ships an `npm-shrinkwrap.json` of the runtime tree (opus-decoder,
@wasm-audio-decoders/common, @eshaz/web-worker, simple-yenc), written by prepack from package-lock.json
(`scripts/shrinkwrap.mjs`), so a user's install gets the reviewed versions and npm checks each one's integrity
(invariant `runtime-deps-ship-a-pinned-tree`). npm installs a shrinkwrapped package's tree under the package itself
(`node_modules/paseo-follow-up/node_modules/`). Bundling the dependencies
into the tarball (`bundleDependencies`) was the other way; the shrinkwrap was picked because it's the lockfile form
the plugin listing's review asks for and is checked by npm on every install.

The worker loads a built copy, `server/vendored/opus-decoder.cjs`, not the package itself. `scripts/vendor-ascii.mjs`
(run by `scripts/build.mjs`) bundles the pinned package into one file with every character above U+007F escaped. The
package keeps its WASM in a `String.raw` template, which Paseo's compiler copies as written, and one such character
makes the worker hold its whole bundle at two bytes a character (invariant 1024). The copy decodes to the same samples
(tests/vendored-decoder.test.ts). It's built, never committed, and ships in the tarball.
### Inbound

A paired developer's messages go through `server/telegram-inbound.ts` (`TelegramInbound`): the channel hands it each
message and button press from the poller's journal.

- **Nothing at start without a bot.** The worker loads inbound and voice (`server/telegram-inbound.ts`,
  `server/telegram-voice.ts` and what they import) with `import()` on a paired bot's first update, or at start when
  `telegram/inbound.json` holds saved work. With no bot connected, neither loads and nothing is read
  (tests/telegram-stays-off-start-up.test.ts).

- **A lone message goes soon; a stream of thoughts is one input.** A message with none in the 30 s before it goes after
  `FIRST_MS` (3 s; it waited 30 s before). One that follows another within `QUIET_MS` (30 s) makes a stream: messages,
  text and voice mixed, collect per chat until it's been quiet for `QUIET_MS` and no voice note is still being
  transcribed. Then they go as ONE message
  (`channelInput` in `shared/channel.ts`: a "Telegram, from <name> (N messages, M voice notes):" line, then each
  message in order, a voice note as `[voice m:ss] <transcript>`, and a last line, `channelReplyInstruction` in
  `shared/agent-text.mjs`, saying to answer with `telegram_send`), so the receiver answers once. `/send` sends now; sent while a voice
  note is still being transcribed, it's kept (`sendNow`, saved) and the batch goes the moment the transcript is in,
  not after the quiet time (issue #994). A message after that waits its own quiet time.
- **Acks.** Each message gets a reaction as soon as it's saved: 👀, or ✍ for a voice note while it's transcribed.
  It gets 👍 once its batch is delivered, never before (a failed delivery keeps the 👀). A reaction that fails on the
  network goes again with backoff, and only the latest one for a message is sent, so a late 👀 never replaces a 👍.
  The reactions setting (`telegram_act` `reactions`) turns them all off. A voice note's transcript comes back as a reply under it, in an expandable
  quote. An unreadable note gets "Couldn't read that voice note" and stays out of the batch.
- **Routing.** To the Assistant by default. `/to` shows buttons (the Assistant and the tracked workspaces' main
  agents), and `/to <words>` matches a workspace by name (`shared/search.ts`). Both set where messages go from then
  on, and `/to assistant` goes back. A reply to a bot message that's about a workspace (each is remembered with its
  target) goes to that workspace's agent. Only a paired person's button press counts.
- **Delivery.** Through the message queue (`MessageQueue.enqueueOnce`): saved before it's sent, and taken once per
  batch key (`telegram:<bot>:<chat>:<first update>-<last update>`), whatever agent it's for. The Assistant gets it as a message from the developer, and so
  does an agent; when the Assistant isn't running, `overseer.ask` starts it. A failed delivery goes again with the
  same key, from 5 s doubling to a minute, without another quiet wait.
- **Forwards and other parts** (invariant 1282, `server/telegram-content.ts`). A forward (`forward_origin`) is marked line
  by line as someone else's words, a forwarded voice note's transcript too, and is never a command or a decision's
  answer. A photo, file, sticker or any other part that can't be delivered is named in one line under the message (an
  album once), saved in `notes` and sent until Telegram takes it; its caption still goes, and so does a voice note's.
- **Nothing lost or twice.** Everything is saved to `telegram/inbound.json` before the update leaves the poller's
  journal, and an update counts as handled only once that save landed (a failed save leaves nothing in memory, so
  the poller's retry runs it again). A command (`/send`, `/to`, `/start`) or a button is saved as handled before it
  runs (invariant 1021): a replay never runs it twice, and one that throws is unmarked so the retry runs it. A batch is frozen and saved
  before its first try: a retry sends the same items under the same key (`telegram:<bot>:<chat>:<first>-<last>`) on
  its own timer, and later messages make the next batch. It counts as delivered once queue.json holds it: every
  `enqueueOnce` return waits for the queue's write, so a failed write throws and the batch stays in inbound.json. The
  queue keeps the keys it took (`handed`, the last 2,000) apart from its settled items, so a replay after a crash, a
  recreated Assistant or any number of settled items since never enqueues a key twice (issue #998). The state is per
  bot: another bot's update ids start clean, and each message keeps the bot it came through, so a batch never mixes
  bots and its key names its own. Inbound starts only once the worker is ready (never two workers on one file), and stops writing when it
  stops. A restart resumes transcriptions, timers and frozen batches.
- **Outgoing words pass one hook.** Every text the inbound path sends to Telegram (acks are reactions, so they
  carry none) goes through `filter`, a neutral hook that can change or drop it. That includes the `/to` picker's button
  labels (workspace names): a label the hook drops isn't offered. What it allows is the data-scope
  decision (docs/data-access.md), so nothing is set here.

### Outbound

An agent answers the developer with `telegram_send` (`follow.telegram-send`, `TelegramInbound.reply`). It's an
action every acting agent can run (`run_action`), and the Assistant lists it directly (`OVERSEER_ACTIONS` in
`server/mcp.mjs`). The reply hint rides each delivered message rather than the session prompt, so it costs nothing
until a message arrives and reaches whichever agent the developer routed to.

- **HTML.** The text is Telegram HTML, sent with `parse_mode: "HTML"` and link previews off. When Telegram refuses
  the markup ("can't parse entities"), the same words go as plain text and the result says `plain`.
- **Once per key.** The agent passes its own `key`; the worker keys it by sender (`agent:<id>:<key>`) and keeps the
  last 500 sends in `inbound.json`. The same key again returns the first send (`duplicate`) and sends nothing. A
  failed send throws and records nothing, so the agent can call again with the same key.
- **Who gets it.** `to` is a paired person's name; without it, whoever wrote last, else the only paired person.
- **Replies come back.** The sent message is remembered with its sender as the target, so the developer's reply to
  it goes to that agent (the Assistant's to the Assistant).
- **Audited and the same hook.** It's a `write` tool, so every send is in the agent's activity, and the text goes
  through the same `filter` hook as everything else the line sends.
- **Pictures (invariant 1077).** `images` takes up to 10, each a `path` in the sender's own folder (resolved like
  `show_card`'s, never outside it; the Assistant has no folder, so it passes card pictures only) or a `hash` of a
  picture on a card (`workspace_cards` lists each card's `pictures`), with an optional HTML `caption`
  (`server/telegram-pictures.ts`). PNG, JPEG, GIF or WebP by their first bytes, at most 10 MB (Telegram's photo
  limit). One goes with `sendPhoto`, 2 to 10 as one album with `sendMediaGroup`, uploaded as multipart.
  - **Captions are text.** Every caption passes the `filter` hook like the text; one it drops drops the send.
  - **Where the text goes.** When no picture has its own caption and the text fits, it rides as the first picture's
    caption (one message). Otherwise it goes on its own: before pictures that have captions, after bare ones.
  - **Nothing cut, nothing silently dropped.** A caption over 1024 characters (as shown) leaves its picture bare and
    follows as text. A picture Telegram refuses (a 4xx) or one that couldn't be read is named in a note after the
    pictures, with the words that rode on it (`botText.picturesFailed`), and so is the caption of one that couldn't
    be read; a note longer than a message is split, never cut. The result says `fallback`, `pictures` (how many went)
    and `notes` (every note sent). A network failure throws; each part (text, pictures, the words after) is recorded
    once sent under the key and a digest of what it sent, so the retry under the same key sends only what's missing,
    and words that changed meanwhile go instead of being skipped. A part's record never answers for a caller's key.
  - **The tool keeps its own image shape.** An agent tool's `images` are read as local files only when the tool takes
    the shared path list (`imagePaths`); `telegram_send`'s objects reach its handler as given.
  - **Replies come back** from any picture of an album, like from the text, from the moment each part is sent (a later
    part failing never changes where an answer to an earlier one goes).

### Answers come back

A request that starts on a channel ends there. When the Assistant relays something the developer asked to an agent
(`send_to_agent`: anything from a channel, or a question typed to the Assistant, `question`), the relay is a
Your-questions request (`via: "assistant"`), and its message follows one contract,
`shared/relay.ts` (invariant 1061, `a-relay-carries-its-id-and-how-to-answer`):

- **The message.** `relayPrompt`: the developer's words under the forward prefix (so the sender rules still read a
  forward), a blank line, then one line with the request id, where it was asked, and the call that answers it
  (`context_reply {requestId, text}`). `parseRelay` reads the id and origin back from any message; the turn-end
  capture finds the message by the same id.
- **Where it was asked.** The worker reads it from the prompt the Assistant is answering (its tail, on the tool call
  only): `channelOf` in `shared/channel.ts` recognises `channelInput`'s header. The request keeps it as `origin`
  (`{ channel: "telegram" }`, or null for Paseo). The model never has to say where it was asked.
- **How it settles.** Like any question: `context_reply`, `note_question` (it matches the open request), or the
  turn's end (the agent's last message). The channel side sends the settled answer to `origin`; a Paseo request
  lands in Your questions.
- **Not a request.** The Assistant's own task forwards from Paseo and `reply_to_ask` (the developer answering that
  agent's own ask) stay plain forwards: no request, no Your-questions row. An agent
  that can't answer with `context_reply` (no tracked workspace's main agent or contributor) gets a plain forward,
  and the tool result tells the Assistant so. A forward queued for another host stays plain too.
- **Answered without asking.** Status questions ("are we ready for the release?") are the Assistant's own to
  answer from what it can read: `workstreams` (PRs, checks, the current ask) and `agent_digest` (open asks, open
  tasks, last steps). It relays only when an agent's judgement is needed.

On Telegram, the channel side is `server/relay-return.ts` (`a-request-ends-where-it-started`). Whichever way the
agent answers a request whose `origin` is Telegram, the answer goes back to the chat that asked:

- **Bound when asked.** The first time an asking request with a Telegram origin is seen (the same save that made it),
  it is bound to the chat that wrote last, the developer's newest message there, and the bot connected then, in
  `telegram/relays.json`. Everything sent about it (the answer, the status, a decision) quotes that message
  (`reply_parameters`, sent anyway if it was deleted). Nothing about the
  chat goes into the request itself. A request first seen already settled (a restart in between) is never guessed a
  chat.
- **Once, through the one path.** A settled request sends one message through `TelegramInbound.reply` (the redaction
  filter, once per key `relay:<id>`): the answer, or that it was answered in a chat that couldn't be read, or why the
  ask failed. A withdrawn one sends nothing. A reply to that message goes to the agent that answered.
- **Never silence.** A request still unanswered 10 minutes after it reached its agent gets one short status
  (`relay-status:<id>`); the answer still follows when it comes.
- **Only its own bot.** Another bot connected since the question means the answer stays in Paseo (Your questions).
  A send Telegram refused for now is tried again a minute later.
- **Off is zero work.** Without a request from Telegram nothing loads: no module, no read, no file, no timer.

### Decisions

A decision asked while the developer is on Telegram is answered there (`a-decision-asked-on-telegram-is-answered-there`,
`server/telegram-decisions.ts`):

- **Which go.** A question an agent opens (`ask_question`, a `needs_you` decision) while it handles a request asked on
  Telegram goes to that request's chat. With the `questions` setting on (off by default), any open question goes to
  the chat that wrote last, while the developer wrote there in the last 30 minutes.
- **One message, a button per option.** The title, the question and the lettered options, the agent's pick marked
  "(Recommended)" as on the card, through `TelegramInbound.reply` (the filter, once per key
  `decision:<workspace>:<question>`, quoting the developer's message when it answers a request); every button label
  passes the filter too. A button carries a short handle (`qa:<token>:<letter>`), never ids.
- **Its PRs are links** (`an-ask-shows-its-links`): a PR or an issue the question names is a link in its text, from the
  workspace's PRs and the question's links; a link the text doesn't name stands under it with its repository's name.
  Slack writes the same in its own markup.
- **The card's pictures with it** (invariant 1077). A question that points at a card (`links: [{ card }]`) with
  images sends them first, as one photo or one album (at most 10, by hash, as `telegram_send`'s card pictures are, each
  captioned with its label and caption; a before/after pair is two), then the question as its own message: an album
  can't carry buttons, and a press settles that message. Videos stay on the card. A picture that can't be read or
  that Telegram refuses is named in a note before the question, never dropped silently; a before image goes even when
  its after is missing. When the album can't go at all (a network failure), the question still goes, alone, under the
  same key.
- **Its text first** (`an-ask-carries-its-text`). A question with a `text` to send or paste gets that text as its own
  message just before it (key `decision:<workspace>:<question>:text`), on Slack too, there as
  plain text (`plain_text`), so `*`, `_` and backticks in it are copied as they are, and its notification isn't read as markup (`mrkdwn: false`). If that fails, the question still
  goes and says the text is in Paseo.
- **Answered like the card.** A press, a reply with an option's letter, or a reply in the developer's own words (the
  card's Something else, `other` with those words) calls `Engine.answer` as the developer: recorded and sent through
  the message queue exactly as Paseo's card sends it. Only a paired person's press counts. The message keeps the
  question, says what was chosen and loses its buttons; a second press says "Already answered." A reply with a letter
  that isn't an option gets a one-line hint.
- **Which one.** A bare letter (not a reply) answers the chat's only open decision. With more than one open it answers
  none, and the bot asks the developer to reply to the one they mean. Nor does a letter answer a question that took
  another's place in the chat (in the thread, on Slack), since it may be meant for the old one: the bot asks for its button. Text that is neither a letter nor a reply to an
  open decision is an ordinary message.
- **Answered elsewhere.** Answered or closed in Paseo (the store's change), the message says so once and loses its
  buttons.
- **Kept per bot.** `telegram/decisions.json` keeps what was sent; another bot connected since never answers or edits.
- **Off is zero work.** Nothing loads before the first decision goes, or at start unless `decisions.json` is there.

### Redaction

The developer chose (Q315, 2026-12-16): the Assistant's words go to Telegram everywhere, work workspaces included,
"we use whatsapp for work, so what's the difference?". So there are no per-host or per-workspace exclusions and no
"never send" list. The `filter` hook is a setting instead, so a rule can be added without code:

- **Off by default.** `telegram/settings.json` keeps `{ enable_redaction, rules }`, kept through disconnect and a bot
  change. Each rule is a JavaScript regular expression (always global; `ignoreCase` optional, checked when it's set)
  and its `replace` (default `[redacted]`), at most 20 rules, each pattern at most 200 characters.
- **A pattern can't stall the worker.** Setting a rule refuses a pattern that doesn't compile, is too long, or can
  backtrack exponentially: a quantified group that repeats inside or has alternatives (`(a+)+`, `(a|aa)*`), or a
  backreference (`riskyPattern` in `shared/channel.ts`). No static check catches everything, so each rule also runs
  in its own `vm` context with a 50 ms limit (`redactWithin` in `server/telegram.ts`). A rule that runs out of time,
  or throws, drops that message (fail closed) and logs which way it failed, never the words.
- **The rules match what the developer reads** (`redaction-reads-what-the-developer-reads`,
  `server/telegram-html.ts`). Every outgoing text passes the one hook with how Telegram reads it: `html` (the bot's
  messages and agents' sends, `parse_mode: "HTML"`) or `plain` (pairing replies, button labels). In HTML the
  entities are decoded (`&lt; &gt; &amp; &quot;` and numeric ones) and the tags set aside, so `ACME-&#52;2`,
  `R&amp;D` and `<b>ACME</b>-42` match as `ACME-42` and `R&D`. A hit is put back escaped where it began, every tag
  stays (the markup stays balanced), and text no rule touched keeps its bytes. A link's address is matched too.
  A replacement's `$1`, `$&` and `$<name>` mean what they mean in `String.prototype.replace`. When Telegram refuses
  the HTML, the plain words sent instead come from the redacted text.
- **The token is cut out always**, whether redaction is on or not (`TelegramChannel.outgoing`), however it is
  written (raw, or with entities), and the cut reads `<token>` in either mode. The worker reads no other secret.
- **Agent parity.** `telegram_status` shows the setting. `telegram_act` action `redaction` (planned, audited) turns
  it on or off and replaces the rules; it's the only control (there's no Settings screen for Telegram yet). Changes go
  one at a time (`changeSettings`), so two at once both land.
- **What it is, in plain words.** The status carries `privacy` (`settings.telegram.cloud`): Telegram bot chats are
  cloud chats, not end-to-end encrypted, and only the bot token is always cut out. The README says the same.

### Tests

`tests/support/fake-telegram.ts` is a local fake of the Bot API on 127.0.0.1. It serves `getMe`, a real long-polling
`getUpdates` that answers early when a test pushes an update, and `sendMessage`. It can also fail calls on purpose and serve files (`addFile`) for `getFile` and the download. `tests/support/ogg.ts` builds real OGG/Opus notes of any length without an encoder (each packet a 20 ms frame of silence). `tests/support/fake-dictation.ts` is a fake engine that counts the parts it gets.
Tests and CI never call the real API. Every name and number in them is invented.

## Slack

The Assistant in a Slack DM (Tom, 2026-12-20: "is it possible to have the telegram assistant experience in slack
instead", for "telegram impersonation concerns" and "sensitive work stuff on my paseo"). The developer makes their own
Slack app from a manifest Follow-up shows; Follow-up talks to it only over Socket Mode, so the host needs no public URL.
Telegram is untouched, and both lines can run at once.

### Off by default

The line is a feature switch, `slack` (Display `enable_slack`, off), per machine: the tokens are kept on the host that
connected, so the switch is never copied to another host. While it is off (invariant 1110,
`slack-off-means-zero`) Settings' Slack section is only its switch and reads nothing, agents are not offered
`slack_status`, `slack_act` or `slack_send` (a call by name gets the switch's words), and the worker never loads `server/slack*.ts`, reads `slack/` or calls Slack.
Turning it on starts the connection when the tokens are there; turning it off closes it. The kept tokens and the
member stay while off.

### Transport

- **Socket Mode.** The app-level token (`xapp-`, scope `connections:write`) asks `apps.connections.open` for a
  WebSocket URL, and Slack sends every event over that socket (`server/slack-socket.ts`, `SlackSocket`). The bot
  token (`xoxb-`) sends messages over HTTPS (`server/slack-api.ts`). There is no webhook, port or tunnel. One socket
  per worker; with no token nothing runs.
- **States.** `connected` once Slack says hello, `backoff` while (re)connecting after a failure (1 s doubling to 60 s
  with jitter, Slack's Retry-After when longer), `unauthorized` when Slack refuses the token (nothing runs until it
  changes), `off` with no token. Slack's `disconnect` (it refreshes connections every few hours) reconnects at once
  and isn't a failure. A socket that doesn't say hello within 15 s counts as failed.
- **Why it reconnects.** A backoff carries `reason`, a short code: Slack's error code, `server_error` for a 5xx,
  `network` for no answer, `closed` or `no_hello` for the socket. `slackBackoffReason` (`shared/slack.ts`) names the
  ones Settings says in plain words ("Slack is limiting requests; retrying in 30 s"); any other code shows Slack's own
  words.
- **Nothing lost, nothing twice.** Each envelope goes to a journal, `slack/inbox.json`, before it is acked. A retry of
  the same event (Slack sends a new envelope with the same `event_id` when an ack is late) is recognised and handled
  once; a press by its `trigger_id`. A handler that throws leaves its envelope pending for another try with backoff;
  after 5 tries it is set aside so the rest go on.
- **Tokens never leave the line.** They ride the Authorization header, never a URL; the socket's URL carries a
  ticket and is cut out of errors too. Every error, log line and status goes through `redactAll`.

### The tokens

The worker takes them two ways and checks them the same: the bot token with `auth.test` (which names the workspace and
the bot user), the app token with `apps.connections.open`. It keeps its own 0600 copies, `slack/app-token` and
`slack/bot-token`. No reply, tool, status, log line or error carries one; they stay out of settings sync, workspace
transfer and Report an issue. Disconnect deletes them.

- **Settings' two masked boxes** (`follow.slack-token`, `SlackChannel.paste`): one token at a time, sent as it is pasted.
  `readToken` tells them apart by their prefix, so the wrong box is fine. The answer is data: which box it belongs in,
  whether it works, and otherwise what is wrong and how to fix it (`explainSlackError`), never what was pasted. An
  accepted token waits in the worker's memory until its pair is whole; then both are kept and the line connects by
  itself. Change beside an accepted token drops it again (`text` null, `SlackChannel.forget`). Over a working line, a new
  token of the same app (or the same bot) is its own pair. Anything refused, and half a pair of another app, leaves the
  working line as it was: a waiting token of another app is dropped when one of the line's own arrives, and `other` says
  so, unless Slack refused the kept one or can't deliver with the kept pair; then the new pair goes in.
  The client sends it with a plain call, since a React Query mutation would keep it, and empties the box with the
  answer. The boxes check one after the other, each on its own clock (`client/in-turn.ts`), so a paste into the second
  never drops the first's. Only a person can call it (agents have the files).
- **Two secret files** (`slack_act` `connect`), for an agent: `request_secrets` asks for `SLACK_APP_TOKEN` and
  `SLACK_BOT_TOKEN`, and connect takes the paths it wrote. Each is read once, only from a regular file under Paseo's
  secrets folder, in the token's shape.

**Tokens of two apps.** Slack accepts an app token of one app and a bot token of another, and the line connects; then
the bot can't post in the app's DM. Slack's docs name no field that proves it (a sent message's reply carries a `bot_id`,
no app; `auth.test` neither), so when Slack refuses to deliver an answer the status carries it as `answer`, and the card
shows Slack's code, "Check that both tokens come from the same app" and both boxes, until an answer goes or a new pair
is kept.

A token Slack refuses later (revoked, the app removed) shows on the status as `tokens` `refused`, with the fix, and its
box comes back.

### One user

The line answers exactly one member of one workspace (invariant 1110.2, `slack-answers-one-user`, `slackSenderIs` in
`shared/slack.ts`): the member the one-time code named, or the member id set in Settings or with `slack_act` `user` (in
Slack: their profile, the menu, Copy member ID), in the workspace `auth.test` named, in a DM with the app. Anything else (another member, another
workspace, a channel or group DM, a bot, an edit) gets no reply and no processing; only `dropped` counts it. Before a
member is set, nobody is answered. The app's own messages echo back as events and are skipped without counting.

**The one-time code** (invariant 1110.3, `slack-code-names-one-member`): once connected with no member, the line opens a
code (six letters and digits, without the ones that look alike), shown only on the status. Whoever sends it to the app in
a DM becomes the member, and the app greets them there (`SlackInbound.greet`), so the first message gets an answer. It
lasts 10 minutes and one use, and counts only from a real member of the bot's workspace. Each sender has five wrong
tries of their own: past them the code stops working for that sender alone, so nobody can block the owner by guessing.
A wrong code is never answered; the card shows how many tries its sender has left, and offers a new code. Only its hash is on disk, so after a restart it takes a new one
(`slack_act` `code`). **Answer someone else** opens one too; the member stays until it is used.

### The app

Each teammate makes their own app: Slack may hand a Socket Mode message to any of an app's open connections, so two
people on one app would lose messages to each other. The app's name therefore carries its owner's, "Follow-up · alice",
so several Follow-ups in one workspace can be told apart.

The first setup step asks for that name. It is prefilled with the first word of the host's global git `user.name`
(`gitFirstName`, read only while the setup steps show), saved as it is typed (`slack_act` `name` for agents) and kept in
`slack/line.json`; empty means plain "Follow-up". `slackAppNames` cuts the names to Slack's limits (35 characters for the
app, 80 for the bot), never through an emoji or an accented letter. **Create your Slack app** opens `slackCreateLink`:
Slack's own create page with the manifest filled in (`api.slack.com/apps?new_app=1&manifest_json=…`). An app that
already exists is renamed in Slack (App Home → display name). The link, the token reading and the words for Slack's
errors are the plugin kit's `slack-setup` module (`shared/slack-setup/`), the same as in Send to Paseo.

The manifest (`slackManifest`) can be pasted instead. It and the link are served in the status's `setup` while the line
isn't connected, so agents read both from `slack_status` and neither ships in the client: Socket Mode and interactivity on, the App Home's Messages tab on
and writable, the bot subscribed to `message.im`, and three bot scopes, `chat:write`, `im:history` and `files:read` (only to fetch the developer's voice clips). No
channel, user or search scope: the app reads nothing but the DMs sent to it and their clips. The app id comes from Socket Mode's hello
and the workspace id from `auth.test`, so the "open this DM" link, `slack://app?team=<team>&id=<app>&tab=messages`
(`slackDmLink`), is filled in once connected. Android has no built-in pin for a Slack conversation; a home-screen
shortcut app takes this link.

**Voice.** See [Slack voice](#slack-voice). The manifest asks for `files:read` for it; an app made before voice needs
the scope added under OAuth & Permissions and a reinstall (until then a clip gets a line saying so).

### Settings

Settings → Agents → Slack (`client/slack-settings.tsx`, text in `shared/text/slack.ts`) sets the line up on one card,
without a chat or a Save button:

1. **Make the app:** the name and the **Create your Slack app** button; the manifest is under **Copy the manifest instead**.
   Someone who already has the app skips it: the first token that works ticks this step (`slackAppMade`, `shared/slack-steps.ts`).
2. **Paste its two tokens:** the two boxes, each with where to find its token and a link to that page (the app's own
   page once the app token named the app). Each is checked as it is pasted, and both good connects.
3. **Say hello:** the one-time code, and a button that copies it and opens the DM in Slack
   (`slack.com/app_redirect`, `slackDmUrl`). The member id by hand is folded under it.

Then it is one line, who it is connected to and **Open the DM**, with the rest under **Details**: the member id, Answer
someone else, the DM link for a phone's home screen, replacing a token, Disconnect. A refused token opens its box
again. The status is read on open and on focus, every 1.5 s while it connects or waits for the code, and every 5 s
while the line reconnects.

### Slack conversation

The developer's DMs go through `server/slack-inbound.ts` (`SlackInbound`), built on the line's first message or press,
or at start when `slack/inbound.json` is there; with the switch off it never loads.

- **A stream of thoughts is one input,** as on Telegram: a lone message goes after 3 s; one within 30 s of the one
  before makes a stream that goes as one message once it's quiet. Each batch is frozen before its first try and goes
  through the message queue once under `slack:<app>:<dm>:<first ts>-<last ts>`; everything is saved to
  `slack/inbound.json` before the socket acks the envelope. A batch is one conversation: messages from before an app
  switch never merge with the next app's. The state loads once, however many callers arrive while it loads.
- **Only the member.** The one-user rule holds on every inbound path twice: the socket drops a DM or a button press from
  anyone else (`slackSenderIs`), and `SlackInbound` ignores one too. The DM answers go to is bound to the member who
  wrote it: when the member changes, nothing goes out (not even `slack_send`) until the new member writes.
- **Threads.** Every answer goes in the thread of the developer's message it answers. A reply in a thread where an
  agent answered goes to that agent; a top-level message goes to the Assistant. The text it gets says to answer with
  `slack_send` (`channelReplyInstructions` in `shared/agent-text.mjs`).
- **slack_send** (`follow.slack-send`, `SlackInbound.reply`): Slack mrkdwn, at most once per `key` (per sender), in the
  thread of the developer's newest DM, through the line's outgoing filter (the tokens are always cut out). Text over
  Slack's 3000 characters per section goes as several sections, never cut off. Once Slack took a message it counts as
  sent, even when the save after it fails, so a retry never posts it twice. The Assistant lists it directly, natively
  and on the stdio bridge alike (`withOverseer` in `server/mcp.mjs`); other agents reach it through `run_action`. Off
  with the switch.
- **Answers come back** (`a-request-ends-where-it-started`): a question the Assistant relays with a Slack origin gets
  its answer, or why there is none, in the thread it was asked in (`server/relay-return.ts` with `channel: "slack"`,
  its state in `slack/`): the route saved with the request, never the thread of a newer DM.
- **Decisions** asked while handling such a question go there as a message with one Block Kit button per option
  (value `qa:<token>:<letter>`, the same `ChannelDecisions` as Telegram's, its state in `slack/decisions.json`), in
  rows of 25 so every option is pressable. A press or a typed letter in the request's thread answers it as the card
  does (a reply there carries the thread's root, `threadOf`); other words in that thread go to the agent as a message.
  With two decisions open in one thread, a letter answers neither and the line asks for a press. The message is
  rewritten without its buttons. A press or letter is saved as unfinished until its answer is recorded, so a worker
  that exits in between answers it when Slack replays the envelope. Slack shows no toast for a press, so a refusal
  ("Already answered.") goes in the thread. After a restart the relay is built again for a decision, from its saved
  routes. What the bot says lives in `server/slack-text.ts` (worker-only).
- **Off means off.** Turning the switch off stops the line, the inbound side, the relay and its timer, and a build
  still loading never starts; decision messages settled meanwhile are updated once it is on again.
- **Forwards.** A message the developer forwards arrives with who wrote it, where and when, beside their own comment;
  several in one message all arrive (`server/slack-content.ts`). Slack's docs don't describe the event: recorded ones
  leave `text` empty and carry the forward in `attachments` with `is_share`. A pasted link's preview (`is_msg_unfurl`
  alone, with text) is no forward. Only an attachment whose address is in the text is a preview; any other is a forward, or named.
  A voice clip someone else recorded (`files[].user`) goes as a forwarded one, and words found only in the blocks beside a
  forward are marked too. Each forwarded line starts with `fwd> `, so nothing in it reads as the developer's
  words (below). At most 20,000 characters of forwarded text a message, the cut said in it and in the thread.
- **Nothing disappears without a word** (invariant 1282). Text and voice clips are delivered ([Slack voice](#slack-voice)).
  Anything else (an image, a file, an unknown kind) is named in one line in the thread, and to the agent after
  `[undelivered] `. The line is saved with the message (`notes` in `slack/inbound.json`) and sent again until Slack takes
  it (`server/line-notes.ts`), across restarts too.
- **Someone else's words.** The checks that ask what the developer asked, approved or answered read one function (`ownWords`,
  `shared/agent-text.mjs`: `startApproval`, `asksForWork`, `developerNote`, the open card, the hook's turn start, a pick in the chat); it skips the marked
  lines and Paseo's envelope, and a message with a forward never answers a decision.

### Slack voice

A DM with a voice clip becomes a voice item in its batch, after its words if it has any (`SlackInbound`, like a Telegram note: the batch
waits while it transcribes). The clip goes to text through the same dictation engine as Telegram's voice notes
(`server/slack-voice.ts`):

- **Only the developer's clips.** The one-user rule runs in `SlackChannel.handle` before anything else
  (invariant 1110.2): a stranger's file is never downloaded, decoded or handed on.
- **The download** (`SlackChannel.download`) uses the bot token, only over HTTPS from `files.slack.com` (plain HTTP
  only to the local fake, a loopback API host), and its errors never carry the token. Redirects are followed by hand,
  3 hops at most, each checked to be HTTPS on that host before it's asked; Slack's sign-in page means the app lacks
  `files:read`, and anywhere else is refused unread. It is capped at 20 MB, checked
  against the size Slack declares (a larger clip is never requested) and again while it streams. A clip that stops early
  (no ffmpeg, not audio) closes its download at once.
- **The container is read from the first bytes**, never from Slack's mimetype. WebM/Opus (a browser's recorder) is
  demuxed in process (`server/webm-demux.ts`) and decoded by the `opus-decoder` Follow-up already ships. MP4/AAC
  (Slack's phone apps, and the copy Slack serves of a clip) goes through **ffmpeg from the host's PATH**: no AAC decoder
  ships with Follow-up, since every one on npm is GPL or LGPL. ffmpeg is checked once, on the first AAC clip or the
  first status read while the line is on, and the answer is kept. It runs with an argument array (never a shell) on a
  0600 temp copy that is removed after (a failing write, such as a full disk, fails the clip), and a run past 120 s is
  killed. Ogg/Opus goes as a Telegram note does. WebM with another audio track (Vorbis) follows its first Opus track;
  only that track's CodecPrivate is read.
- **A clip never holds the batches.** Its whole run (download, decode, the engine) is bounded at 10 minutes
  (`TRANSCRIBE_MAX_MS`): past that its download is aborted, every engine call it still waits on fails at once
  (`abortableEngine`, so it lets go of the decoder pool and the next clip runs), and its requests are dropped from the
  engine link (`EngineLink.call` takes the clip's signal; only Slack passes one, so Telegram and the dictation boxes keep
  the engine's no-timeouts rule). Its recordings are cancelled by the id given up front, a start that never answered
  too, each cancel bounded, and it fails like an unreadable clip. Settling it is saved
  with retries, and a clip saved as transcribing with nothing running (a restart, a failed save) starts again when the
  state loads.
- **What the developer sees.** A clip that can't be transcribed gets one line in its thread: AAC with no ffmpeg ("AAC
  clips need ffmpeg on the host"), no `files:read` scope, a damaged or empty file, or too slow. The line goes only to
  the member the clip came from, in their DM, while they're still the line's member on that app. Every send from
  the line (notes, answers) is checked against its member under the line's own lock, the one `setUser` takes, right
  as the request goes (`SlackChannel.withApi(fn, member)`): a member changed at any point before that gets nothing. `slack_status` reports
  `aacVoice` (ready, or needs ffmpeg) once connected, null while the check runs: a status reply never waits on it, and
  Settings asks again until it's known. Settings shows a warning only when ffmpeg is missing, so it shows before the
  first clip fails.
  `FOLLOW_UP_FFMPEG_BIN` points at another ffmpeg.

### Tests

`tests/support/fake-slack.ts` is a local fake of Slack on 127.0.0.1: `auth.test`, `apps.connections.open`,
`chat.postMessage` and `chat.update`, and a Socket Mode WebSocket (a minimal RFC 6455 server, no dependency) that
says hello, sends envelopes, records acks and can ask for a refresh, drop the socket, withhold hello or revoke the
tokens. Tests and CI never call the real Slack; every id, name and token in them is invented.
