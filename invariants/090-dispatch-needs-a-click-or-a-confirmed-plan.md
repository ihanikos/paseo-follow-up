90. **Dispatch needs a click or a confirmed plan** (`dispatch-needs-a-click-or-a-confirmed-plan`). New creates a
   workspace only from the developer's click (`follow.dispatch` from the dialog) or an agent's confirmed plan (the
   `dispatch` tool: a dry run first, then confirm with its plan id). The plan freezes the resolved project and the
   instructions' hash; a confirm whose project or instructions changed since is refused. Preview, sources and Settings →
   Dispatch only read. The one other way is a followed main agent's `start_workspace`, which needs no plan when the
   developer's own recent message in that chat asks for the workspace (`any-agent-starts-a-workspace`). The Overseer's own dispatch also passes its new-workspace gate (invariant 105). Guarded by
   `tests/dispatch-flow.test.ts` and `tests/overseer.test.ts`.
