193. **A feature turned off costs agents nothing** (`settings-turn-features-off-for-agents`). A 2.6 feature an agent
   drives has a Display switch, on by default (an unreadable or older document reads on, invariant 7): cards
   (`enable_cards`, `show_card`) and questions asked in chat (`enable_chat_questions`, `note_question`), in Settings →
   Display → Chats (Screenshots and reports from agents, Keep the questions you ask; Agents → Questions until 2.7). Off, the tool is in no session's list and refuses a call (`featuresOff`, one table,
   `FEATURE_TOOLS` in `shared/agent-text.mjs`, read by `toolList`, the native attach, the per-call check, the bridge and
   the hook through `brief.json`), no paragraph or sentence that names it reaches the agent (workspace text, the
   bridge's instructions), and nothing of it is drawn (cards: `useCardsOn`). A new feature that adds a tool and words
   joins `FEATURE_TOOLS` with its switch. The same release's Show Follow-up beside a chat (`enable_dock_beside_chat`)
   gates every chat open's side-panel step (`rowOpenSteps`' `dock`). 2026-12-01, the developer before 2.6.0 stable:
   "I want users to be able to turn off the custom agent panels for example, and to configure if the sidebar opens the
   follow-up tab or not". Guarded by `tests/feature-switches.test.ts`.
