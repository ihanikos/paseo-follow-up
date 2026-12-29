478. **One Assistant, on one host** (`one-assistant-on-one-host`). With Follow-up on two hosts or more there is one
   Assistant, and its host alone runs the jobs that exist once for the developer: the Assistant (its periodic
   recreation included), the morning round (the Linear queue, the brief's sources, Compass), the daily message, the
   ranker, PR statistics and the Pull requests page's warm read. Workers never reach each other, so the app chooses
   (`chooseAssistantHost`, `shared/assistant-host.ts`): the newest choice any copy holds stands while its host has
   Follow-up, online or asleep (nothing takes over on its own; only a host online without a copy, or one Paseo no
   longer lists, gives it up, with one notice); two Assistants meeting keep the one whose sources are set up, else the
   one started first; a fresh fleet takes the host with most tracked workspaces; nothing is chosen while an online copy
   hasn't answered. The app tells every copy (`follow.set-fleet`, `client/assistant-host.ts`); a copy told another host
   has it archives its own Assistant (its files stay) and gates every one-host job on `oneHost()` (`server/fleet.ts`);
   a copy never told (one host, an older app) runs everything, as before. Every client call of a one-host RPC goes
   through `useRoutedRpc`, which sends a contract in `ONE_HOST_RPCS` to the Assistant's host from any route (the
   choice lives on `globalThis`, shared by every copy), and the merged sources take the Assistant, today's message,
   priorities, the queue and Compass from that host's copy. While the app is open it carries the other hosts' rows to
   the Assistant's host on change, at most once a minute and never while hidden (`follow.fleet-rows`), so
   `workstreams`, `route_candidates` and the ranker read every host, each row naming its host; `send_to_agent` to
   another host's agent is queued and goes onto that host's own message queue (invariant 36) the next time the app sees
   both, or is dropped after a day and listed by `assistant_host`. The panel's header names the host ("on dev-box"),
   Settings' host line says what runs there. A Telegram or Slack line is connected on that host too: the cards call it
   alone (`useLineRpc`; offline is said, never tried elsewhere, so a pasted token stays with it), a worker told another
   host has the Assistant refuses a new line, and one it already has stays. A press on the Assistant (its pinned
   row, today's card, Set up, Open full) opens the chat of that host's copy through its client
   (`a-press-on-the-assistant-goes-to-its-host`, `client/open-assistant.ts`), whichever copy drew it: a worker told
   another host has it names none, and an older one still names the one it had before, archived. The copy is found by
   its host, never by a registry's key: Settings lists the same copies under its own. That host's copy off the page, the panel opens without a chat, and the merged sources name no Assistant. No Move (Q287 = A).
   2026-12-14, the developer: a teammate with Follow-up on a laptop and a VM had an Assistant, a brief, Compass
   reads and PR statistics on each. Guarded by `tests/one-assistant-on-one-host.test.ts`,
   `tests/assistant-opens-on-its-host.test.ts`, `tests/line-on-the-assistants-host.test.ts`,
   `tests/line-cards-on-two-hosts.test.ts` and `scripts/check-multi-host.mjs --assistant`.
