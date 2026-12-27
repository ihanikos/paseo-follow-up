260. **Send to Paseo's setup says what is true** (`send-to-paseo-setup-says-what-is-true`). Setup's Send to Paseo page
   (invariant 451) and Settings → Connections → Send to Paseo (without the picture) show the same card
   (`client/send-to-paseo.tsx`) saying what the PR page gives, Follow-up's own picture of it, and two steps, each
   with its detected state and what to do next (`sendToPaseoNext`; `shared/send-to-paseo.ts`, `server/send-to-paseo.ts`): the plugin from Paseo's plugin list
   (absent, installing, off, running) and pairing from the plugin's own `send-to-paseo.summary` (unpaired, working).
   What couldn't be read is `unknown` or `checking`, never absent, and every read answers within `REPLY_MS` from a 10 s
   cache. Install is Paseo's own plugin install of `npm:send-to-paseo`, one click (or the command beside it), answering
   `installing` at once; Turn on fixes a plugin turned off in Paseo. The card checks only while on screen, until it
   works; it is never in Needs you, Home or a notice, and once it works Settings shows one Working line. Agents read
   and install through `send_to_paseo_status` and the planned `set_up_send_to_paseo`; pairing stays the developer's.
   2026-12-05, the developer: "I want people that use my plugin and don't know it can be shown on the PR page to know
   it can ... detect the plugin got installed and configured". Guarded by `tests/send-to-paseo-setup.test.ts`;
   renders: `scripts/screenshots.mjs --only send-setup`.
