1424. **The Slack app moves whole, and nothing changes until it does** (`slack-app-moves-whole`). Slack hands a message to any
   one open connection of an app, so exactly one plugin may be connected. The line asks `server/line-owner` before every
   connect and, once there is a record, before every ack. A move closes the connection first, names the new owner for a
   time, and comes back by itself when nobody confirms; a confirmed one never does. The app is given to the plugin `slack`
   only, never to one that merely asks. Every message is handled once whichever way it comes (`ts`): live, passed on by
   the plugin, or read back after a gap. "Couldn't ask" the plugin is never "it is gone": only a plugin that isn't there,
   or says it doesn't use the app, lets the line take the app back by a press. A move back that ran out of time while the
   plugin was removed counts as the plugin's for the card and for that press, or nobody could ever settle it.
   Whom the moved app answers is set by a person too, in that plugin's Settings (a-person-sets-who-a-line-answers): the line
   follows what the plugin itself says of that, and `slack_act` `connect` without files keeps whom it answered.
   Without that plugin there is no record, no extra file, no read of the chat's history, no call to it, no tool and no
   setting: the same connect as before (with invariants 1110, 1110.2 and 1110.3 as they were).
   No key is in an answer, a log or an error: the plugin is told the folder. Its files are read only inside its own.
   2026-12-27, Tom wants the Slack app to work with any assistant, also without Follow-up. Guarded by
   `tests/slack-handover.test.ts`, `tests/slack-owner.test.ts` and `tests/slack-off.test.ts`; the plugin's repo stops each
   side at every step of a move against this code.
