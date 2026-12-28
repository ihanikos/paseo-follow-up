124. **Your question always gets its answer** (`your-question-always-gets-its-answer`). A question the developer asks an
   agent (Your questions' field, `/ask` in its chat, More context, an agent's `ask_context`, or typed in the agent's own
   chat and recorded by it with `note_question`, `via: "chat"`) goes only to an agent
   that can answer it (`questionRecipient`, `contextRecipient`: a tracked workspace's main agent or a contributor, never
   the caller) and always ends: `context_reply`, else the first turn end after delivery captures the agent's final
   message (`finalMessage`: its last message with the Codex pieces right before it, each without Paseo's
   `---` boundary) after the question from the turn read the worker already makes (`capturedAnswer`; `agent.turn_ended`, any
   provider, no hook), marked "from its chat"; when the agent worked on it and said nothing it is "answered in its chat"
   with Open chat; a turn that only compacted, or didn't have it, settles nothing (invariant 1457); a send that fails for
   good fails it; Withdraw settles it. Kept 30 days, at most 200 per workspace. A chat question is the agent's to record:
   just before its final reply it calls `note_question` once with the developer's words and its answer, just the answer
   (`note-question-takes-the-answer`: one call, not `note_question` then `context_reply`; measured 2026-12-05 at two
   model requests a question turn), answered at once (tool text plus one workspace-text line, no classifier), one row per
   message and never a double of a delivered `/ask` (`ContextRequests.note`); called without the answer, its
   tool's reply asks for `context_reply` with just the answer before the turn ends (`noteQuestionNext`), capture
   anchors on the developer's message before that call (`capturedChatAnswer`), and its answer counts as read at once when it
   lands while that agent's chat is on screen (`landedOnScreen`, `client/chat-seen.tsx`), else when the developer writes
   in that chat again. On the card it clamps to 3 lines behind Read all (`clampsAnswer`). 2026-11-28, the developer: questions asked in chat should "appear naturally" there (reverses
   Q172 B=a).
   2026-11-26, the developer (Q172): "I ask an agent something, and the answer gets lost in the chat"; More context
   answered only on a card, for 24 h, and an answer without `context_reply` said only "read its chat". Guarded by
   `tests/your-questions.test.ts`, `tests/context-requests.test.ts`, `tests/context-recipient.test.ts` and
   `tests/chat-questions.test.ts`.
