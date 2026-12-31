1153. **The Assistant's asks are questions** (`the-assistants-asks-are-questions`). A decision or action the Assistant
   asks with `needs_you` is a real question (Q1, Q2…) on one record under the reserved key `assistant`
   (`state.assistant` in `state.json`, beside the workspace list and never in it: no list, count, repair or Home row
   sees it). Every surface answers that one question: the top of its side panel ("Asks you", Home's `NeedsYouBlock`),
   its chat card, its sidebar row ("Asks you · 2 · <first ask>") and the Telegram or Slack message. An answer on any one
   settles the others, and the answer goes to the Assistant itself (`workspaceId: null` on the queue target, matched by
   agent). Its tools and prompt carry no workspace-agent leftovers: no `make_main_agent` or Wait, no
   done-per-turn `needs_you` paragraph, and `show_card` and `needs_you` describe its own chat.
   2026-12-21, the developer: the Assistant "can ask me questions and ... needs you ... inside the transcript. And on
   the sidebar it displays [one]. But I can't see in the assistant, in one place, all the stuff that need me." Its
   `needs_you` was a brief only: no question, nothing in its panel, and an answer from Telegram or Slack left the card
   open. Guarded by `tests/assistant-asks.test.ts` (fails on main: no `assistant` key).
