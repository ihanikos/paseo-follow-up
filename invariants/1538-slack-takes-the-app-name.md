1538. **Slack takes the app's name, and no name asks first** (`slack-takes-the-app-name`). The app is made as
   "Follow-up (name)" with only what Slack accepts in it: English letters, digits, space, dot, dash and underscore. An
   accent becomes its plain letter, the rest is left out, a long name is cut inside the brackets, and a line under the
   field says what comes out when that differs from what was typed; the typed name is kept as it is. Create with nothing
   left of the name asks in the page, once per press, and says why a name helps; the way back to the name comes first.
   An app that exists is never renamed or asked about. The developer, 2026-12-28: "if the user doesnt put a name, it
   asks him if hes sure he wants to create without a name and why a name will help". `shared/slack.ts` `slackManifest`,
   `shared/slack-setup/`, `server/slack.ts` `setup`, `client/slack-settings.tsx`. Guarded by
   `tests/slack-channel.test.ts` and `tests/slack-app-icon.test.ts`.
