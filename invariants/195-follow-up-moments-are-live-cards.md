195. **Follow-up's moments in a chat are live cards** (`follow-up-moments-are-live-cards`). Three of Follow-up's
   moments in an agent's chat draw as a compact card in the created card's frame (`TimelineCard`,
   `client/timeline-card.tsx`), never a raw tool call: a card the agent showed (`show_card`), a question it asked
   (`ask_question`) and a question the developer asked in chat (`note_question`). One pure parser decides
   (`followChatItem`, `shared/moments.ts`), and a card reads its state live from the stores the client already keeps
   (the live list's `shownCards` and `questions`, Your questions' requests), so it makes no request of its own: Waiting
   for you, then Answered with the choice or Withdrawn; Asking, then Answered and kept (never the answer again: it is right
   below in the chat). A tap opens the thing
   in the workspace's Follow-up view (the card; the question in Needs you, docked beside the chat as Show Follow-up beside
   a chat says; Your questions). With the new workspace view on (invariant 220) the tap opens its reader at the
   question's or card's row (`openViewAt`, `viewAtRow`), and a chat question, with no Your questions there, is words
   only and never names it ("answered in this chat"); a removed card, a settled question or one
   not read yet is words only. Never noisy, one item per moment: each card, question or request draws once, at its
   first call, and its finished follow-on calls fold into it (`foldsIntoMoment`; the transform returns no items, so
   Paseo's group neither shows nor counts them): a re-show or remove of a drawn card, a repeated ask, `record_answer`,
   `withdraw_question`, a repeated note, the `context_reply` that answers it. Running, failed and refused calls, and
   calls for a moment no card stands for, stay in Paseo's group; routine tools stay routine. The off switches
   (invariant 193) hold at both ends: Agent cards off draws no card item and Questions you ask in chat off no question
   item, in the transform (`featuresOff`) and at render. 2026-12-01, the developer: "More nice timeline items for
   follow-up stuff, when creating a custom panel for example, or user questions, I really like the new agent and new
   workspace timeline items". Guarded by `tests/moment-cards.test.ts` and `tests/chat-grouping.test.ts`.
