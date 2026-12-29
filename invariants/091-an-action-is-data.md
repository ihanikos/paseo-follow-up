91. **An action is data** (`an-action-is-data`). A New action is a validated record (`dispatchActionSchema`): a name, an
   icon from a fixed list, instructions that are a template with known placeholders only (an unknown one is refused by
   name when saved), a workspace kind, a branch rule and an agent. No action runs code, names a team, repo or person,
   or reaches past its own fields; the body a source brings is clipped to 4 KB. `{why}` is a Compass suggestion's
   quote, who said it, when and its date (`whyText`), empty for any other source; the built-ins carry it. Settings → Dispatch and the agent tools
   edit the same list through the same RPCs. Send as is has no text of ours: its
   template, `{input}`, is the box character for character; it can have no other, and no other action can have it. Where it
   stands and whether it shows is a field of its own (`asIs`), never part of the saved or synced `actions`: a Follow-up
   from before it can't read a list with an action it doesn't know, and would go on with an empty file. Guarded by
   `tests/dispatch-core.test.ts`, `tests/going-back-a-version-keeps-dispatch.test.ts`, `tests/new-settings.test.ts` and
   `tests/compass-suggestions.test.ts`.
