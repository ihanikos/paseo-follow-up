1303. **Any followed main agent starts a workspace in one call** (`any-agent-starts-a-workspace`). When the developer asks
   the agent they're talking to for a new or separate workspace, that agent's `start_workspace` starts it, with no second
   tool and no plan to confirm: the developer's recent message in that chat is the go-ahead (`startAsk`, read by
   the server from the chat, never from what the agent claims). Only a plain request counts: a start verb whose object is
   the workspace, or work sent to a separate, dedicated or top-level workspace or its own, or a yes to the agent's offer. A yes with a condition ("yes, once the
   checks pass") or with another answer behind it isn't one (`notYetAYes`, `shared/overseer.ts`). Only a
   condition on the start itself counts: an instruction or a deadline behind a yes leaves it a yes, and so does what isn't clear.
   Anything else is a dry run ("fix the pill in a new workspace", "create a new workspace button", "but not yet"): that
   costs one call, a wrong start costs a workspace and an agent. The Assistant's check takes more than it did only for
   those plain forms. The new agent
   gets the developer's words as they were said; text that isn't theirs goes only as background, labelled so. The
   workspace is top level (no parent in Paseo), followed, has its goal from those words and a main agent of its own that
   reports to the developer, in a mode never stricter than the caller's. It works from a chat without a project, for a
   workspace without one (`project: "no-project"`), and on another host. The answer has the link, and the chat shows a card
   with Open. Agents learn of it from one line; the hook says it once a turn when Paseo's create tools were used for such
   a request, and never blocks. The Assistant keeps its own `start_workspace`. 2026-12-23, the developer: "It's having a
   hard time with opening a workspace for me, maybe we should make a tool call for dispatch / creating a workspace
   through follow-up?" and "it looks like the agent had to start a workspace, then the agent, why 2 tool calls?" Guarded
   by `tests/any-agent-starts-a-workspace.test.ts`, `tests/start-approval-corpus.test.ts`, `tests/tool-budget.test.ts` and, with real agents,
   `scripts/check-start-workspace.mjs`.
