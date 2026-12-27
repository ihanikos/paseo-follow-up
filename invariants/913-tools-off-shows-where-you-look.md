913. **A session without Follow-up's tools shows where the developer looks** (`tools-off-shows-where-you-look`). The
   first time an interactive session opens without any of Follow-up's tools (invariant 911), Home shows a notice in the
   one-time notices' slot (`ToolsOffNotice`, `client/tools-off.tsx`) and that agent's chat a card (`TOOLS_OFF_KIND`,
   appended by `server/tools-off-cards.ts` once the agent is loaded), both naming the provider, the reason and its fix
   in `toolsOffText`'s words. The card goes into an agent's chat once, ever (`tools-off-cards.json`, the last 500
   agents): a reopened session never adds a second; with Cards in the chat off nothing is appended and nothing waits.
   Read on either closes both: Display `notices_seen[toolsOffKey(provider, why)]` (`tools-off:<provider>:<reasons>`,
   at most 60 characters), which an agent writes with `set_display` (agent parity); `agent_settings` returns every
   provider whose last session got none as `toolsOff`, with that key. A new reason is a new key and shows again; a
   later session with the tools takes its provider off. 2026-12-16: a developer was told only in an agent's reply and
   Settings → Agents, and asked for something more indicative. Guarded by `tests/tools-off-notice.test.ts` and
   `scripts/check-tools-off.mjs` (the harness renders, and Read on the card closing Home's notice).
