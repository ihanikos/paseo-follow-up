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
  (`botKey`), because update ids are per bot. A renewed token of the same bot takes both over (`renew`: under the
  journal's lock, the token file last), so what still waits is handled once; another bot's start empty.
- **Backoff.** A failed request waits 1 s, doubling up to 60 s with jitter. Telegram's 429 `retry_after` wins when
  it is longer. A 409 (another poller or a webhook holds the bot) is `conflict` and waits the maximum. A 401/404
  (the token is wrong or revoked) is `unauthorized`: polling stops until the token changes.
- **A failed read.** Only a missing token file means no bot. One that can't be read now is a `backoff` too: said in the
  log and in `lastError` by its kind, and read again. The same holds for every file of both lines (who is paired, what
  waits, the redaction rules): nothing is sent unchecked, set aside or saved over meanwhile (invariant 1633,
  `server/kept-file.ts`).
- **Every call has a limit.** 15 s, plus the long-poll wait for `getUpdates` and time for an upload's size. It covers
  the answer's body, so an answer that stalls after its headers ends too and counts as a network failure.
- **The token never leaves the API module.** It is part of every request URL (`/bot<token>/...`), so every error,
  log line and status goes through `redact`. A network failure, a timeout or an API error never carries it
  (tests/telegram-poller.test.ts forces each one).

### The token

In Settings the developer pastes it into one masked box (`follow.telegram-token`, `TelegramChannel.paste`): the token
alone or BotFather's whole message with it. It is checked with Telegram as it is pasted and kept only when it works; the
box is emptied with the answer, which is plain words and never the text. No agent tool reaches that call. A refused token
changes nothing, so a working line stays up. With nobody paired, the one-time code is made at once.
The call waits for Telegram's answer (15 s at most): the person is looking at "Checking…" for exactly that. A Disconnect, or
a newer token that was kept, wins over a check that ends after it (the box's or Connect's): that token isn't saved, and the
answer says so.

An agent takes the file way: the developer attaches the token with Attach Secrets (`TELEGRAM_BOT_TOKEN`), and Connect (`follow.telegram-act` `connect`) gets that file's path. Attach Secrets deletes its file after a day, so the worker reads it once:
only a regular, token-shaped file under `$PASEO_HOME/secrets`, never a link out of that folder. It checks the token
with Telegram (`getMe`, which must be a bot) and keeps its own copy at `telegram/token`, mode 0600
(`server/telegram.ts`, `TelegramChannel`).

- Only `server/telegram.ts` and the poller read the copy. No RPC, tool, status, log line or error carries it.
  Settings show only whether a bot is connected and its @username.
- The copy stays out of settings sync, workspace transfer bundles and Report an issue's diagnostics. None of them
  reads `telegram/` (tests/telegram-pairing.test.ts guards it).
- Disconnect (`follow.telegram-act` `disconnect`) deletes the copy, the offset, the journal and pairing. Connecting another
  bot replaces the copy and resets pairing. The same bot keeps it, also with a new token (BotFather's /revoke): the bot's id
  decides, not the token.

### Pairing

**A person sets whom a line answers** (invariant 1425, `a-person-sets-who-a-line-answers`), for Telegram and Slack: only in
Settings, where the one-time code shows. `telegram_act` has no `pair`, `slack_act` no `user` or `code`, and what an agent
reads says that a code is open and where, never the code or its link (`lineSeen` in `server/agent-parity.ts`).

Only paired people reach the Assistant. A bot's first code opens by itself once its token is kept, also when an agent
connected it; the card's button (`follow.telegram-act` `pair`) makes another. It is a one-time code: 6 characters from an
alphabet without look-alikes, valid 10 minutes (`CODE_TTL_MS`), voided after 5 wrong tries over all senders
(`CODE_TRIES`), kept in `pairing.json` as a hash and on screen only while it's open. The status for Settings
carries `pairing`: tap `https://t.me/<bot>?start=<code>` then Start (Telegram shows only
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
(`unpair`) removes one person or everyone: `who` is a name (everyone who shares it), a user id, or a pairing's `at` from the
status, which is that person alone. Settings' Remove sends `at`.

**Consumed (invariant 1021).** An update the pairing step handles, whatever came of it, never reaches the Assistant: its
id is saved as consumed in the same write as its effect (`pairing.json`), so the poller's replay or retry of it does
nothing. The code that just paired someone stays known for an hour: the link paired them, and the code they typed
after it is consumed too (beta.9 forwarded it to the Assistant).

### Settings and tools

Settings → Connections → Telegram (`client/telegram-settings.tsx`, text in `shared/text/telegram.ts`) sets the line up on one
card, without a chat or a Save button. Until then it is one row, **Set up**: nothing runs before a bot is connected, so
there is no switch. Its steps:

1. **Make your bot:** a button that opens BotFather's chat with `/newbot` already written.
2. **Paste its token:** the masked box ([The token](#the-token)).
3. **Say hello:** a button that opens the bot's chat with the one-time code in the link, so Start is all there is to press.
   The code is under it for another device, with the tries left after a wrong one (`code` in the status), and **Get a new
   code** once it is used up or ran out.

Then it is one line, which bot it is and whom it answers, and **Open the chat**. **Details** has the people (Remove, Add
someone), the reactions and questions switches, replacing the token, what a bot chat is, and Disconnect. A revoked token
opens its box again; a bot another program reads says so. The status is read on open and on focus, every 1.5 s while a code
waits, and every 5 s while the line is in trouble. Redaction rules are set by an agent only.

`follow.telegram-status` (`telegram_status`) reads the channel. `follow.telegram-act` (`telegram_act`, planned) runs the
same handler as each button, except the one that makes a code: `connect` (it takes the secret's path, and the agent never reads the file),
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
- **Routing.** To the Assistant, a reply to an agent's message too (invariant 1342): the line keeps what each agent sent
  (the last 500 messages, the newest 50 whole), and the reply brings it along in lines marked `[thread]`, with the
  agent's id and workspace, so the Assistant can pass the reply on. It brings the whole text once, then only its start.
  The developer's own `/to` is the one way to write to an agent directly: `/to` shows buttons (the Assistant and the
  tracked workspaces' main agents), `/to <words>` matches a workspace by name (`shared/search.ts`), and both hold until
  `/to assistant`. Only a paired person's button press counts.
- **Delivery.** Through the message queue (`MessageQueue.enqueueOnce`): saved before it's sent, and taken once per
  batch key (`telegram:<bot>:<chat>:<first update>-<last update>`), whatever agent it's for. The Assistant gets it as a message from the developer, and so
  does an agent; when the Assistant isn't running, `overseer.ask` starts it. A failed delivery goes again with the
  same key, from 5 s doubling to a minute, without another quiet wait.
- **Forwards and other parts** (invariant 1282, `server/telegram-content.ts`). A forward (`forward_origin`) is marked line
  by line as someone else's words, a forwarded voice note's transcript too, and is never a command or a decision's
  answer. A photo, or an image sent as a file, goes to the agent ([Images on a line](#images-on-a-line)); a video, file,
  sticker or any other part that can't be delivered is named in one line under the message (an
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
- **Only with the lock.** While the previous worker still holds `worker.lock`, the lines are its own: sends, `telegram_act`,
  `slack_act` and the token boxes are refused, and only the status answers (invariant 1366).
- **Who gets it.** `to` is a paired person's name (or user id, when two share one). Without it, the only paired person;
  with several, nothing is sent and the refusal names them ([below](#who-asked)).
- **Replies go to the Assistant.** The sent message is remembered with its sender and its words, and the developer's
  reply brings both to the Assistant, who passes on what is for that agent.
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

The developer phones their assistant; the assistant does the talking with everyone else. An agent's answer never goes
to a line by itself: it comes back to the Assistant, which tells the developer what matters, where they asked
(`answers-come-back-to-the-assistant`). When the Assistant relays something the developer asked to an agent
(`send_to_agent`: anything from a channel, or a question typed to the Assistant, `question`), the relay is a
Your-questions request (`via: "assistant"`), and its message follows one contract,
`shared/relay.ts` (invariant 1061, `a-relay-carries-its-id-and-how-to-answer`):

- **The message.** `relayPrompt`: the developer's words under the forward prefix (so the sender rules still read a
  forward), a blank line, then one line with the request id, where it was asked, and the call that answers it
  (`context_reply {requestId, text}`). `parseRelay` reads the id and origin back from any message; the turn-end
  capture finds the message by the same id.
- **Where it was asked.** The worker reads it from the prompt the Assistant is answering (its tail, on the tool call
  only): `channelOf` in `shared/channel.ts` recognises `channelInput`'s header, `threadOf` Slack's thread, and `noticeOrigin`
  (`shared/relay.ts`) the first line of one of Follow-up's notices, so a question asked again keeps its place. The
  request keeps it as `origin` (`{ channel: "slack", thread }`, or null for Paseo). Only with several Slack threads
  open does the Assistant name one (`send_to_agent`'s `thread`), and it must be one a recent message came from.
- **How it settles.** Like any question: `context_reply`, `note_question` (it matches the open request), or the
  turn's end (the agent's last message; `a-turn-answers-only-what-it-had`). Your questions lists it too, with where it was asked.
- **Not a request.** The Assistant's own task forwards from Paseo and `reply_to_ask` (the developer answering that
  agent's own ask) stay plain forwards: no request, no Your-questions row. An agent
  that can't answer with `context_reply` (no tracked workspace's main agent or contributor) gets a plain forward,
  and the tool result tells the Assistant so. A forward queued for another host stays plain too.
- **Answered without asking.** Status questions ("are we ready for the release?") are the Assistant's own to
  answer from what it can read: `workstreams` (PRs, checks, the current ask) and `agent_digest` (open asks, open
  tasks, last steps). It relays only when an agent's judgement is needed.

`server/answers-back.ts` brings it back. For Slack, Telegram and the Assistant's own chat in Paseo alike:

- **One notice per answer.** A settled request sends the Assistant one message (`answerReport` in
  `shared/answer-report.ts`, key `answer:<id>`): where it was asked, their question, the workspace and agent, the
  answer, and how to answer there (`slack_send` with the thread, `telegram_send`, or its chat). It is told to read it,
  ask the agent again if it is unclear, and say what matters in its own words.
- **The real answer always arrives.** A `context_reply` that comes after the request had settled (`late`: its chat was taken
  for the answer, the ask failed, or the agent corrects itself) is one more notice, key `answer:<id>:<n>`, marked as a
  correction. It goes however long after, as long as the request is kept. The same text again
  isn't told, nor is any reply to a question the developer withdrew.
- **Why there is none, too.** An ask that failed, or was answered in a chat that couldn't be read, comes back the same
  way. A withdrawn one says nothing.
- **Never silence.** Ten minutes after the agent got the question without an answer, the Assistant hears so once
  (`answer-slow:<id>`) and tells the developer where it stands; the answer still follows. When the agent's turn was
  stopped or failed and nothing runs there, the notice says so. An agent stopped after it is told of once more, ten
  minutes after it stopped (`answer-stopped:<id>`).
- **Never the developer's words.** The notice opens `Follow-up notice: `, which no reader takes for the developer
  (`shared/message-sender.ts`), the question and the agent's words are on `[thread] ` lines (invariant 1282), and it is
  never sent in one envelope with the developer's own message.
- **Once, across restarts.** `answers.json` keeps the ids of the requests seen while they were asking. One first seen
  settled is old and isn't told. The first run after an update takes over what a line still owed (`relays.json`).
- **No Assistant to tell:** the answer waits and is tried again, a minute later, then less often. Asked on a line, it goes
  there itself after ten minutes ([below](#straight)).
- **Off is zero work.** Without a request through the Assistant nothing loads: no module, no read, no file, no timer.
  Each answer costs one Assistant turn and no other model run.

`server/relay-return.ts` keeps where on a line a question was asked, for the decisions below
(`a-request-ends-where-it-started`): the first time an asking request from a line is seen (the same save that made it),
it is bound to the person who asked ([below](#who-asked)), their newest message there and the bot connected then, in the line's
`relays.json`. Another bot connected since means a decision stays in Paseo. A settled request is marked answered there,
so an older version after a rollback doesn't send its answer again.

### Who asked

Several people can be paired on Telegram. What one of them asked for goes to that person, whoever wrote last
(`a-line-answers-the-person-who-asked`, `server/telegram-people.ts`):

- **Read where it's certain.** When the Assistant asks an agent or hands over work, the worker looks up the message it
  is answering among those the line still keeps (`LineOwed.askedBy`), with the chat each came from.
- **Kept with the request.** In `relays.json` for a question to an agent, in `handoffs.json` for handed-over work. From
  there it goes along to the answer's notice, the decisions' (one notice per person) and what goes [straight](#straight).
- **Told to the Assistant.** With several people paired, a notice ends with whose it is, for `telegram_send`'s `to`.
- **Looked up once, when it goes out** (`askersChat`). Until then the chat stays as it was kept (`keptChat`), so an asker
  who was unpaired since is never mistaken for nobody, and theirs never goes to the one person left. That several were there and nobody knows
  who asked is kept too (`chat: null`), for the same reason.
- **Never guessed.** Two people's messages in one prompt, a request from before this was kept, or someone unpaired since:
  the Assistant still hears of it, and Follow-up itself sends nothing there. It is in Paseo. With one person paired and
  nobody recorded, it is that person's.
- Open questions while the developer is on Telegram (the `questions` setting) were asked by nobody there: they go to who
  wrote last. Slack has one member.

### Assistant out

What the developer writes on a line is kept until the Assistant answered it, and when it can't, Follow-up says so there
itself, without AI (`a-line-message-is-kept-until-answered`, `server/line-owed.ts`). Slack and Telegram run the same code.

- **Kept.** The message is in `owed.json` before it is handed to the Assistant. It leaves once the Assistant
  finished the turn that had it, or was stopped after it sent something in that conversation (on Slack: in that thread).
  A turn that already ran when the message joined it counts only if the Assistant wrote there or called a tool after it;
  else the message waits for its own turn. If none starts within two minutes it goes again, later each time, and nothing
  is said on the line: the Assistant is there.
  While the end of its turn is still being read, up to two minutes, nothing is said or sent: it isn't known yet.
  A turn that failed after a first "on it" didn't finish: the message stays, and the plain line says so.
  An agent's answer on its way to the Assistant for a line is kept the same way.
- **A turn that couldn't be read.** A finished turn may have only compacted, which answers nothing, and its read can fail.
  If the Assistant wrote in that conversation meanwhile, the message is answered and never goes again. Otherwise the turn
  is read again every 30 seconds until two minutes after its end (`readTurn`, `server/turn-timeline.ts`), also after a
  restart. Work in it answers the message. Still unreadable: the message goes again, at once the first time and then after
  15, 30 and 60 minutes, with the line that asks to write nothing if it was answered. Nothing is said on the line.
- **Sent again.** A turn that failed or was stopped before that leaves the message owed. The same words go again, still
  as the developer's, with one `[thread] ` line under the header that says so and asks not to repeat what was done or written, and to write nothing if it had answered in full. When:
  a minute after the usage limit resets, else after 5, 15, 30 and then every 60 minutes, and at once when the Assistant
  finishes another turn. While Session Guard holds the Assistant nothing is sent; the turn it resumes counts. An
  Assistant archived meanwhile: the one that starts next gets it. Each try has a key of its own
  (`<key>:again:<n>`), which the message queue takes once, so a restart in between never sends it twice.
- **Stopped twice.** After a second stop of the same message someone stops it on purpose: it isn't sent again, and one
  plain line says so and to write again. A stop by Session Guard, or by Follow-up's own next message, doesn't count.
- **Is it in a turn?** Only its turn events say so (`server/turns-seen.ts`), in any order: turns that fail at once can have
  their ends told before their starts, and an Assistant that looked busy for good would leave every message waiting.
- **First after a start.** Nothing else has to happen in Paseo first: the hand-over uses the worker's own connection until
  an event brings Paseo's API.
- **Said once.** One plain line per outage on each line, in the message's thread: why (out of usage, stopped, an error,
  off, on another host, a permission in Paseo, Paseo not reachable), until when if that is known (in the developer's time
  zone), and that the message is kept. After a failed or stopped turn it takes 15 seconds, so a turn that takes its place
  says nothing; a message that hasn't started gets it after two minutes. The outage ends when the Assistant finishes a
  turn.
- **Busy.** Two minutes behind a turn on something else: one line per such turn, that this message is next. The
  Assistant's own long turn on the message says nothing.
- **Someone else's line.** When the line's chat or member changed, what the one before wrote is dropped: nothing is said
  or sent. While the line isn't connected everything waits.
- With nothing owed there is no timer, and with no line `server/line-owed.ts` is never loaded.

### Straight

Ten minutes into an outage, an agent's answer or an open decision that waits goes to the line itself
(`still-out-after-ten-minutes-it-goes-straight`, `server/line-owed.ts`, `shared/straight.ts`), the same on Slack and
Telegram:

- **What.** An answer to something they asked on the line, with their question, and each decision still open, with its
  buttons, in the thread it belongs to. The first line says "Straight from Acme export, because the Assistant can't
  answer now." An answer past 3,000 characters is cut and says the rest is in Paseo. It passes the line's filter.
  The developer's own messages and news of handed-over work keep waiting for the Assistant.
- **When.** Ten minutes after Follow-up saw that the Assistant is out. One that comes later in the same outage goes as
  soon as the Assistant hasn't started on it for two minutes. Busy with another turn isn't out. The plain line above
  says "you get it in about ten minutes at the latest".
- **Never twice.** What still waits in the queue is taken out first; one leaving at that moment, or that may have left,
  stays the Assistant's. One that couldn't go is tried again, but not while a turn runs, nor once the Assistant wrote about it.
  An answer the Assistant already wrote about, and a decision it already put, don't go. Settled meanwhile: nothing goes.
- **The Assistant is told.** Its notice stays, but instead of asking it to tell the developer it says what already went
  out and not to send it again. That is the one turn it costs. `slack_send` and `telegram_send` turn down a decision that
  is on the line already. A notice never starts an Assistant that isn't there.
- **Across a restart.** `owed.json` says that it goes before anything is taken out or sent, and the line's keys send it
  once. The content is read from the notice, so what an earlier version saved goes the same way.
- **The filter dropped it:** the Assistant gets it as before, to say in other words.

### Decisions

Agents don't post their decisions on a line. The Assistant gets them and puts them to the developer in its own words
(`decisions-go-through-the-assistant`, `server/decision-bundle.ts`), on Slack and Telegram alike:

- **Which.** A question an agent opens (`ask_question`, a `needs_you` decision) while it handles a request asked on a
  line, or in work the Assistant handed over from there. With Telegram's `questions` setting on (off by default), also
  any other open one while the developer wrote there in the last 30 minutes. Every other question stays in Paseo.
- **Together.** A line's decisions are collected for two minutes from the first. What was answered, withdrawn or put
  off meanwhile drops out; the rest is one notice, so one Assistant turn and no other model run.
- **What it gets.** Per question: its id, workspace and agent, Slack's thread, the whole question with its options and
  the agent's pick, the PRs and pages it names, its cards, whether it has a text to send, and its link in Paseo
  (`server/decision-links.ts`, `shared/decision-report.ts`). All of the agent's words are on `[thread] ` lines (invariant 1282). `send_to_agent`
  takes a thread the notice names, so a question back to an agent keeps its place.
- **Kept.** `decision-bundle.json` holds what waits, and is gone when nothing does. The notice's key is on disk before
  it is handed over, so a restart never tells it twice. From there it is kept like an answer ([above](#assistant-out)).
- **Told once.** A decision in handed-over work that goes this way gets no second word that points at its card.
- **Still out after ten minutes:** the open ones go to the line themselves ([above](#straight)).
- **No Assistant here** (off, on another host, never started), or the Assistant's own question: it goes to the line
  itself, as below. An agent's decision that can't go now (no network) waits and is tried again; the Assistant's own
  question isn't tried again on the line, and stays in Needs you.
- **Off is zero work.** Without a decision for a line the module is never loaded.

**How a decision reads** (`decisions-a-person-can-read`, `server/line-decision.ts`), the same on Slack and Telegram, for the
Assistant's messages and for those Follow-up posts by itself:

- **One decision, one message**: its title as one bold line (`asks`; not when the words start with it), its words, its options,
  then its own buttons right under them. No list of titles.
- **Each option has its letter above the buttons.** One that the words don't name by its letter gets a line "A. label"
  (`namesOption`; in doubt the line is written). The recommended one's line ends with "(Recommended)" (`recommendedIn`). When the
  words name it only in passing, every option gets its line.
- **A button is short and never cut**: the letter with the label. When one label of a decision doesn't fit in 24 characters,
  all its buttons are letters alone (`buttonLabels`). Short ones stand side by side. Slack also gives the recommended one its
  primary style.
- **An option that starts work says so in one line** (`a-press-runs-its-plan`, [ai-roles.md](ai-roles.md), `onALine` in
  `server/held-plans.ts`): how many workspaces, the project and every name, whole. Under it stands only what isn't usual:
  an issue that already has a workspace, another base branch, name, agent or folder. When the new agent is told more, it says
  "It also gets instructions from the Assistant." and a button "Show its instructions" ("Show A's instructions" with two such options).
- **A text to send or paste is behind "Show the text to copy"**, never posted by itself (`an-ask-carries-its-text`).
- **A press on such a button** (`qs:<token>:t` or `qs:<token>:<letter>`, `show`) posts it in the decision's thread, under a line
  that says what it is and for which decision. A text to copy is alone in its own message, so a long press copies exactly that;
  instructions are in one message with their line, without quote marks. Both go as plain text on Slack and escaped on
  Telegram, without a link preview, so nothing in them mentions anyone or loses a character. Only a press that would count as an answer
  opens it. Once: a second press says it is there already, and when only the line went, the next press sends only the
  text. Answered, closed or changed since: it says that, and shows nothing. It answers nothing.
- **Never cut.** A text to paste that is longer than one message isn't split, because half a command does something else:
  the press says to open the card. Instructions too long for one message go on in further ones, split at line ends.
  A decision too long for Telegram has less under its title, never part of a link (`clipLinked`). An answer that doesn't fit in
  its message is shown shorter there; the recorded one is whole.
- **Hidden parts.** Everything passes the line's redaction. When it hid a part, the line over the text says so. When it hid a
  part of the message, or of what the new agent is told, a press on an option that does something does nothing and says to
  open the card. So does a start whose names don't fit.

An option that starts work has a short button ("A. Start 1 workspace", `startButton`). A press here is the same
press as the app's. One that couldn't be recorded says so, and never "Already answered".

- **It starts at most what its message showed.** Each entry of `decisions.json` keeps, per option, which plans the
  message showed (`starts`, their short ids), and `developerAnswer` checks them in the write that records the answer.
  Fewer by now is fine. A plan the message didn't show, one that came back under a new id included, refuses the press
  or the typed letter: nothing starts, the chat says so, the card goes out again once as it is now, in the same chat
  and thread, and the old message ends with "This card has changed since, so nothing is done from here. It was sent
  again as it is now." If it can't go out, the old message stays and the next press tries again. Only one place gets it: a message about
  the card in another chat or thread says that it is in Paseo. An entry from before
  `starts` was kept counts only while the option's line is the same.
- **A card that comes back** (its start in chat failed or was refused, [ai-roles.md](ai-roles.md)) goes out again where
  its last message is, on Slack or Telegram, in that chat and thread (`lastOf`, `relayAgain` in `index.server.ts`),
  whatever that line's `questions` setting says. One that never went to a line stays in Paseo. Its old message then says
  it was sent again as it is now, also when it had already said "Closed in Paseo." (`endStale`).
- **On a card that was sent again only its buttons count** in a Slack thread, and a bare letter on Telegram doesn't: the
  letter may be for the older message.

The Assistant's message with its buttons (`buttons-under-the-assistants-message`, `ChannelDecisions.put` in
`server/telegram-decisions.ts`), the same on Slack and Telegram:

- **Sent.** `slack_send` and `telegram_send` take `decisions` (up to 3, by workspace too, as two workspaces can both have
  a Q1). One: `[{ workspaceId, questionId }]`, and `text` is its words. Two or three: each brings its own `text`, and the
  one on top is an optional opening line. Anything else is refused with one sentence that shows how. Only the
  Assistant passes them: another agent is told to use `ask_question`. One that isn't open any more, or that went
  [straight](#straight) and is still open there, sends nothing, and the error names it.
- **Several go one after the other**, in order, in the same thread, each kept in `decisions.json` as soon as it is out
  under a key of its own. When one fails, or Paseo stops in between, what went out stays answerable, the error says
  which that is, and the same call again sends only the rest. One that closed meanwhile is then left out and named (`notSent`).
- **The sender sees what went out.** The answer's `messages` are the messages as the developer reads them, as redaction left
  them when they went (a dry run: as it is now), with their buttons and what stands behind them: the pictures that really went, and the note about one that didn't.
  The same key again answers `duplicate` without them, and after a send that broke off `before` names what was out
  already. `sent` is true as soon as anything went, the opening line too. `dry_run: true` gives the messages and sends
  nothing, for any message.
- **A press** records the developer's answer as the card does and starts no Assistant turn. The message then says "You
  chose B. JSON." under the words. The same
  decision put in two messages is settled in both.
- **Answered or withdrawn first.** The message says so in one line and loses its buttons; a press after it
  isn't recorded. When the message couldn't be rewritten then, the press does it. An answer the Assistant recorded from
  the developer's words reads "Answered: ...", one given in Paseo "Answered in Paseo: ...".
- **A letter** counts only when it can mean one thing: a reply that is just an option's letter, to its
  message. In a Slack thread, where a reply names no message, that message (or what a press showed of it) is also the last
  one sent there and its decision the only one open there. Everything else, a bare letter in the chat included, goes to the Assistant.
- **With it.** Its card's pictures go just before (Telegram); what can't go is named under the words ("In Paseo: Two layouts"), and so is each
  card with pictures that didn't fit the message's one album of ten. So `images` and `decisions` don't go together.
- **Once per key**, across a crash right after the send: the buttons' handles come from the key.
- **Sent before this.** An entry of `decisions.json` without the message's key (`put`) works as below. Until
  2.12.0-beta.9 one message could ask several: those entries share a key, and the message keeps its numbered list and buttons.

One that goes to the line itself (`a-decision-asked-on-telegram-is-answered-there`, `server/telegram-decisions.ts`):

- **One message, a button per option.** The title, the question (once, when it only says the title again) and the lettered options, the agent's pick marked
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
- **Its text** (`an-ask-carries-its-text`) is behind "Show the text to copy", as [above](#decisions).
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

### A start is said there

`the-start-is-said-where-they-asked` (`server/handoffs.ts`). When the Assistant starts something on words from Slack or Telegram, the claim keeps
the line and thread of the quoted message before anything is created (`Overseer.claimStart`). Once the workspace is there, Follow-up posts one
line: what started, as a link to it, and an **Undo** button (`undo:<dispatch id>`). The Assistant's tool reply says so, so it doesn't say it too.
The button works in the chat its line stands in, for an hour, and does what Undo does in Paseo. After an Undo, from there or from Paseo, the line
says what became of the workspace. When the line is off, or Follow-up doesn't know whose Telegram chat it was, the Assistant is told instead.

### Two hosts

With Follow-up on two hosts or more, the Assistant runs on one of them (invariant 478), and a line to it is connected
there. This holds for Telegram and Slack; with one host nothing here applies, neither words nor calls.

- **The card is the Assistant's host's, on every screen.** Under its heading it says which ("On dev-box, where your Assistant runs"), and its reads, its
  changes and what is pasted go straight to that host's copy (`useLineRpc`, `client/fleet.ts`). Slack's switch is the
  same host's.
- **That host is offline:** the card says so and has no box. A call that fails on the way says why under the box. Nothing is
  tried on another host, queued or kept, so a token is only ever where it works.
- **A line another host already had** keeps working and has its own card under that host's name ("Telegram on laptop"). The update moves and
  disconnects nothing. What is written to the Assistant there waits, and the line says once where to connect
  (`Overseer.away`). Once the Assistant's host has a line too, that card has one button to disconnect the old one.
- **Telegram lets one program read a bot.** When the other reader is Follow-up on another host, the status names it.
- **The worker holds it too.** On a host that isn't the Assistant's, `follow.telegram-token`, `follow.slack-token` and
  `connect` in `telegram_act` and `slack_act` are refused with the right host's name, unless that host has the line
  already. A secret's file is on the host of the agent that asked, so there it isn't read at all, and it is never
  carried across: connect in Settings, or with an agent on the Assistant's host.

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
  it on or off and replaces the rules; it's the only control (Settings doesn't show the rules). Changes go one at a
  time (`changeSettings`), so two at once both land.
- **What it is, in plain words.** The status carries `privacy` (`CLOUD_CHATS`): Telegram bot chats are
  cloud chats, not end-to-end encrypted, and only the bot token is always cut out. The README says the same.

### Tests

`tests/support/fake-telegram.ts` is a local fake of the Bot API on 127.0.0.1. It serves `getMe`, a real long-polling
`getUpdates` that answers early when a test pushes an update, and `sendMessage`. It can also fail calls on purpose, stall an answer after its headers (`stall`) and serve files (`addFile`) for `getFile` and the download. `tests/support/ogg.ts` builds real OGG/Opus notes of any length without an encoder (each packet a 20 ms frame of silence). `tests/support/fake-dictation.ts` is a fake engine that counts the parts it gets.
Tests and CI never call the real API. Every name and number in them is invented.

## Slack

The Assistant in a Slack DM (the maintainer, 2026-12-20: "is it possible to have the telegram assistant experience in slack
instead", for "telegram impersonation concerns" and "sensitive work stuff on my paseo"). The developer makes their own
Slack app from a manifest Follow-up shows; Follow-up talks to it only over Socket Mode, so the host needs no public URL.
Telegram is untouched, and both lines can run at once.

### Off by default

The line is a feature switch, `slack` (Display `enable_slack`, off), per machine: the tokens are kept on the host that
connected, so the switch is never copied to another host. Settings shows the Assistant's host's ([Two hosts](#two-hosts)). While it is off (invariant 1110,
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
  changes), `off` with no token (one that can't be read now is `backoff`, read again). Slack's `disconnect` (it refreshes connections every few hours) reconnects at once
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

### Slack: one owner

Slack hands each message to any one open connection of an app, so two plugins connected to one app lose messages to each
other. The app can move to the Slack plugin (`paseo-slack`), so both read one small record before every connect:
`plugin-data/slack-line/<app id>.json` (`server/line-owner/index.ts`, `LineOwner`; `server/line-owner/files.ts` writes it).

- **No record, nothing changes.** There is none until somebody moves the app, and then the line connects as it always
  did. It never writes one by itself.
- **Not its app, no connection.** The socket is `held`: nothing is asked of Slack, and what was already in the journal is
  still handled. With a record, it is also read before each ack: an event that arrives after the app changed hands is
  neither kept nor acked, so Slack sends it to the new owner. Nor is one whose connection ended before it was saved, or
  one nobody could say it for: then the connection closes and the record is asked again.
- **A move is tried first.** The record then names the new owner, the old one and until when. The new one confirms by
  creating `<app id>.<trial>.decided`, which can be created only once. When the time is up unconfirmed, the old one
  creates it instead and connects again, also when the new one was removed or crashed. It is linked into place whole, so on
  a disk without hard links no app is given away, and the answer says why (`hardLinksWork`).
- **A record that can't be read connects nobody.** The status says so, and it is read again with backoff.

### Slack: moved

Paseo for Slack (`paseo-slack`, id `slack`) can hold the app instead, for Follow-up and other plugins. Its page moves the app
there and back (invariant 1424, `slack-app-moves-whole`); without that plugin nothing here is loaded, asked or written.
`shared/slack-line.ts` has the messages both sides send, `server/slack-handover.ts` (`SlackHandover`) this side of it.

- **There.** The plugin asks `follow.slack-handover` to `give`: the connection closes, the record names the plugin for the
  time it asked for, and the answer says which app, member and DM, where the tokens are, and which messages are handled
  (each by its `ts`; one that is saved and not yet delivered counts, and is delivered from here). Asked again during the
  same move, the answer is the same. With over 1,000 messages still to handle here nothing is given yet. It is given to the plugin `slack` only. Once the plugin confirmed the record and
  nothing waits in the journal, the two tokens are renamed `*.moved`: kept for the way back, never connected with.
- **A move that isn't confirmed** ends by itself (above) and the line connects with its own tokens.
- **Then the plugin passes messages and presses on** to `follow.slack-in`, which answers once they are saved. They go the
  way every DM goes. Only the line's own app and member count; another member only when the plugin itself says it answers
  them (they sent the code there). Who gets new messages doesn't count: a thread that began here still comes here. The same message twice, by any way, is handled once (`stamps`).
- **An app that several people share** has no move: the plugin writes the record when this computer joins and removes it when
  it leaves. So Follow-up offers itself (`slack.take`) only to a plugin whose `slack.status` says `shared: true`, at its start
  and whenever the plugin looks. An older plugin is offered nothing
  and given no app (nor is one that doesn't say), so Follow-up can't be chosen there.
- **Answers that don't count yet.** Whoever runs a shared app could write or press in somebody's name. So on an app that
  somebody else runs, the plugin marks what it passes on `unproven`, until the person switches on "My answers in Slack count"
  in its settings. An unproven message reaches the Assistant alone and as nobody's own words, so it allows nothing: no
  merge, no start, no step on a pull request, typed or as a voice clip. An unproven press, or a letter for a decision,
  answers nothing, and the thread says why. While the plugin says `counts: false`, a decision goes out without buttons and with a link to its
  workspace in Paseo, or to the Assistant's chat for its own (`server/slack-asks.ts`). An agent can't call `follow.slack-in`.
  The message says so under its header (`UNPROVEN_INPUT`), and what the Assistant passes on opens with that too when such a
  message is among those it is answering (`theirMessages`, `heard-words-allow-nothing` in [ai-roles.md](ai-roles.md)), or was
  the last one before a notice that it answers now (`lastUnproven`). It answers no open ask then, also beside a message of
  theirs that counts, and `record_answer` refuses while that is all they said since the ask. "Started" comes without Undo.
- **A typed answer that comes late** (`late`, over 10 minutes after it was written) answers no decision: it could be for an
  earlier one in that thread. It goes on as words, with its own time.
- **Answers go out through the plugin** (`slack.send`, `slack.edit`, `SlackChannel.via`), with one key for every try, so a
  try whose answer got lost is never posted twice. A message sent before the move is still changed with the kept bot
  token. A picture or voice clip is read from the copy the plugin made (`slack.file`), only inside its own folder.
- **Back.** The plugin gives the record back and tells what it handled (`take`). The line connects, reads back and only
  then confirms, so a way back that fails leaves the app with the plugin. New messages are handled as soon as it connects;
  reading back waits for `take`, at most 30 seconds (`lent`), so what the plugin handled isn't handled here again.
- **Reading back** (`server/slack-read-back.ts`): after each connect with a record there, the DM, the newest 20 threads
  and as many of those the plugin handed back are read from the last handled message, at most a day. A message that has the app's answer, the one-time code and what
  the plugin still passes on stay out. Where to read from is saved before anything new is handled, so a restart goes on;
  when it can't be saved the connection closes and tries again.
- **What the card says** (`moved` in `slack_status`): moving, connected through the plugin, another agent gets the
  messages, the plugin isn't connected, isn't running, or didn't answer. A plugin that couldn't be asked is never called
  gone. When it is gone or doesn't use the app, **Connect here again** (`slack_act` `connect` without files) takes the app
  back with the kept tokens, unless they are another app's than the line has now; while it uses the app, that and pasting the tokens again are refused with why.

### The tokens

The worker takes them two ways and checks them the same: the bot token with `auth.test` (which names the workspace and
the bot user), the app token with `apps.connections.open`. It keeps its own 0600 copies, `slack/app-token` and
`slack/bot-token`. No reply, tool, status, log line or error carries one; they stay out of settings sync, workspace
transfer and Report an issue. Disconnect deletes them, and a token still being checked at that moment (Settings' box or
`connect`) isn't kept.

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
`shared/slack.ts`): the member the one-time code named, or the member id set in Settings (in
Slack: their profile, the menu, Copy member ID), in the workspace `auth.test` named, in a DM with the app. Anything else (another member, another
workspace, a channel or group DM, a bot, an edit) gets no reply and no processing; only `dropped` counts it. Before a
member is set, nobody is answered. The app's own messages echo back as events and are skipped without counting.

**The one-time code** (invariant 1110.3, `slack-code-names-one-member`): once connected with no member, the line opens a
code (six letters and digits, without the ones that look alike), shown only on the status. Whoever sends it to the app in
a DM becomes the member, and the app greets them there (`SlackInbound.greet`), so the first message gets an answer. It
lasts 10 minutes and one use, and counts only from a real member of the bot's workspace. Each sender has five wrong
tries of their own: past them the code stops working for that sender alone, so nobody can block the owner by guessing.
A wrong code is never answered; the card shows how many tries its sender has left, and offers a new code. Only its hash is on disk, so after a restart it takes a new one
(the card's button). **Answer someone else** opens one too; the member stays until it is used.

### The app

Each teammate makes their own app: Slack may hand a Socket Mode message to any of an app's open connections, so two
people on one app would lose messages to each other. The app's name therefore carries its owner's, "Follow-up (alice)",
so several Follow-ups in one workspace can be told apart.

The first setup step asks for that name. It is prefilled with the first word of the host's global git `user.name`
(`gitFirstName`, read only while the setup steps show), saved as it is typed (`slack_act` `name` for agents) and kept in
`slack/line.json`; empty means plain "Follow-up". `slackAppNames` keeps what Slack takes of it (letters a to z, digits, space, dot, dash,
underscore: Slack makes a username out of the bot's name and refuses the whole manifest when it can't, as it did for
"Follow-up · alice") and cuts it to Slack's limits (35 characters for the app, 80 for the bot), never the closing
bracket. When that isn't what was typed, a line under the field says what the app will be called (`setup.note`).
**Create your Slack app** asks first when there is no name (`setup.ask`: why one helps, back to the name, or create
without it), in the page and only while there is no app yet. It opens `slackCreateLink`:
Slack's own create page with the manifest filled in (`api.slack.com/apps?new_app=1&manifest_json=…`). An app that
already exists is renamed in Slack (App Home → display name). The link, the token reading and the words for Slack's
errors are the plugin kit's `slack-setup` module (`shared/slack-setup/`), the same as in Send to Paseo.

The manifest (`slackManifest`) can be pasted instead. It and the link are served in the status's `setup` while the line
isn't connected, so agents read both from `slack_status` and neither ships in the client: Socket Mode and interactivity on, the App Home's Messages tab on
and writable, the bot subscribed to `message.im`, and three bot scopes, `chat:write`, `im:history` and `files:read` (only to fetch the voice clips and images the developer sends it). No
channel, user or search scope: the app reads nothing but the DMs sent to it, their clips and their images. The app id comes from Socket Mode's hello
and the workspace id from `auth.test`, so the "open this DM" link (`slackDmLink`) is filled in once connected. Until the developer has written to the app it is
`slack://app?team=<team>&id=<app>&tab=messages`, which on Android only opens Slack; from then on the line knows the DM
(`SlackInbound.dm`, invariant 1338) and the link is `slack://channel?team=<team>&id=<DM>`, which opens the chat. Another app or member
goes back to the first form until they write. Android has no built-in pin for a Slack conversation; a home-screen
shortcut app takes this link ([steps](#the-chat-on-your-phones-home-screen)).

**Voice and images.** See [Slack voice](#slack-voice) and [Images on a line](#images-on-a-line). The manifest asks for
`files:read` for both; an app made before voice needs the scope added under OAuth & Permissions and a reinstall (until
then a clip or an image gets a line saying so).

### The chat on your phone's home screen

On Android, a shortcut can open the DM with one tap (tried on one phone, 2026-12-24):

1. Install the [HTTP Shortcuts](https://play.google.com/store/apps/details?id=ch.rmy.android.http_shortcuts) app (Google
   Play calls it HTTP Request Shortcuts).
2. In it, create a new shortcut of the type **Scripting Shortcut**.
3. Its whole script is one line, which Settings → Connections → Slack → Details has ready to copy, with your own ids in it, once
   you have sent the app a message: `openUrl('slack://channel?team=<TEAM_ID>&id=<DM_CHANNEL_ID>', 'com.Slack');`
4. Save it, then long-press the shortcut and place it on the home screen.

Settings and `slack_status` (`homeScreen`: the steps, the app's link and the script, null until the DM is known) both take
it from `homeScreen` in `server/slack-text.ts`, so the Assistant can hand you the same line. An iPhone, a computer and other
launcher apps are untested. [Slack's docs](https://docs.slack.dev/interactivity/deep-linking) list `slack://` for iPhone,
Android, Mac and Windows, and show `slack://channel` with a channel's id; they don't say it takes a DM's.

### Settings

Settings → Connections → Slack (`client/slack-settings.tsx`, text in `shared/text/slack.ts`) sets the line up on one card,
without a chat or a Save button:

1. **Make the app:** the name and the **Create your Slack app** button; the manifest is under **Copy the manifest instead**.
   Someone who already has the app skips it: the first token that works ticks this step (`slackAppMade`, `shared/slack-steps.ts`).
   Once there is an app to give it to (Create was pressed, the manifest copied, or a token is there; the first two are
   remembered on the device), one optional line: Follow-up's icon, a link to its 1024 px file on GitHub (`SLACK_ICON_URL`)
   and one to where Slack takes it, Basic Information → Display Information, since a manifest can't carry an icon. That
   link is the list of the developer's apps until the App-level token names the app. It stays under the code
   until that is used, then it is only under Details. Send to Paseo's setup has the same line.
2. **Paste its two tokens:** the two boxes, each with where to find its token and a link to that page (the app's own
   page once the app token named the app). Each is checked as it is pasted, and both good connects.
3. **Say hello:** the one-time code, and a button that copies it and opens the DM in Slack
   (`slack.com/app_redirect`, `slackDmUrl`). The member id by hand is folded under it.

Then it is one line, who it is connected to and **Open the DM**, with the rest under **Details**: the member id, Answer
someone else, the DM link, the steps that put it on a phone's home screen, the app's icon, replacing a token, Disconnect. A refused token opens its box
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
- **Threads.** Every answer goes in the thread of the developer's message it answers. Everything the developer writes
  goes to the Assistant, whoever answered in the thread (invariant 1342). The text it gets names the thread (its id and
  first words) and brings what agents sent there, each with its id and workspace (`threadInput` in
  `shared/channel.ts`): the whole text once, then its start. Every such line is marked `[thread]`, so nothing in it
  counts as the developer's words (invariant 1282). The last 500 threads are kept with an agent's last 5 messages in
  each, whole in the newest 50. A file from before 2.11.0 pointed threads at agents: it's read into the new shape, and a
  reply that was waiting for an agent goes to the Assistant under the key it had. The text ends by saying to answer
  with `slack_send` (`channelReplyInstructions` in `shared/agent-text.mjs`).
- **slack_send** (`follow.slack-send`, `SlackInbound.reply`): Slack mrkdwn, at most once per `key` (per sender), in the
  thread of the developer's newest DM or the one `thread` names (one the line knows, else an error that says so),
  through the line's outgoing filter (the tokens are always cut out). Text over
  Slack's 3000 characters per section goes as several sections, never cut off. Once Slack took a message it counts as
  sent, even when the save after it fails, so a retry never posts it twice. The Assistant lists it directly, natively
  and on the stdio bridge alike (`withOverseer` in `server/mcp.mjs`); other agents reach it through `run_action`. Off
  with the switch.
- **Answers come back to the Assistant** ([above](#answers-come-back)), which answers in the thread the question was
  asked in. Where that is stays in `slack/relays.json` for the decisions.
- **Decisions** asked while handling such a question reach the Assistant ([above](#decisions)). One that goes to the
  line itself is a message in the request's thread with one Block Kit button per option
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
- **Nothing disappears without a word** (invariant 1282). Text, voice clips ([Slack voice](#slack-voice)) and images
  ([Images on a line](#images-on-a-line)) are delivered. Anything else (a file, an image that can't be fetched, an unknown kind) is named in one line in the thread, and to the agent after
  `[undelivered] `. The line is saved with the message (`notes` in `slack/inbound.json`) and sent again until Slack takes
  it (`server/line-notes.ts`), across restarts too.
- **Someone else's words.** The checks that ask what the developer asked, approved or answered read one function (`ownWords`,
  `shared/agent-text.mjs`: `startApproval`, `findQuote`, the open card, the hook's turn start, a pick in the chat); it skips the marked
  lines and Paseo's envelope, and a message with a forward never answers a decision.

### Images on a line

What the developer sends or forwards on Slack or Telegram reaches the agent as an image (`server/line-images.ts`), under
the message's words: `[image] plan.png` names each in the order they go, and a forwarded one's line is inside its
forward's `fwd> ` lines. The batch waits while they are fetched.

- **The download** goes one at a time, streamed, at most 5 MB each (the agents' limit), and counts as an image only by
  its first bytes (PNG, JPEG, GIF, WebP). Slack's follows a voice clip's rules (`SlackChannel.image`: HTTPS on Slack's
  file host, each redirect checked); a picture linked from another site is named, never fetched. A failed try goes again,
  three at most, two minutes a picture. An original over 5 MB or of another kind (HEIC) goes as the smaller copy Slack made,
  its name saying so; Telegram's photo goes at its largest size that fits.
- **Kept only until delivered.** The files go to the pasted images' store (invariant 97: 0600, `images/`), and
  `inbound.json`, then `queue.json`, keep their refs. The queue removes them once the agent has them. A worker's start
  removes what none of these files names; it never does when it can't read one of them.
- **At most 6 images and 20 MB go in one message** to an agent, so more become several batches, each with a key of its own.
- **When one can't go**, a line in the thread names it with why: no `files:read` scope and how to add it, a file Slack
  doesn't open to the app (a forward from a chat it isn't in; `auth.test`'s scopes tell the two apart), too large, not an
  image, too slow. The agent gets `[undelivered] ` with its name. An agent whose provider takes no images gets the words, and
  the thread says so.
- An image is never a decision's answer, its caption never a command, and its file name never the developer's words.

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
  (no ffmpeg, not audio) closes its download at once, and one whose time is up before the request is never asked for.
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
  state loads. Stopping the line (Slack switched off, the worker stopping) ends a clip in progress the same way, with no
  notice: it stays saved as transcribing. A notice never holds the batch, and every Web API call's 15 s limit covers its
  answer's body (`slackApi`), so an answer that stalls after its headers ends too and is tried again.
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
`chat.postMessage`, `chat.update`, `conversations.history` and `conversations.replies`, and a Socket Mode WebSocket (a minimal RFC 6455 server, no dependency) that
says hello, sends envelopes, records acks and can ask for a refresh, drop the socket, withhold hello or revoke the
tokens. Tests and CI never call the real Slack; every id, name and token in them is invented.
