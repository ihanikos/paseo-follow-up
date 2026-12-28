4. **Agents act on others, not themselves.** An agent can't sign itself off, answer its own question through
   `answer_question`, or act on its own brief, except recording that the developer's chat message answered it
   (`record_answer` id `"card"`, invariant 280). Goal, tasks, questions and Done belong to the main agent.
   Contributors get `workspace_status`, `workspace_now`, `register_pr`, `sync_workspace`, `show_card` (their cards say who wrote them), `link_item`, `unlink_item`, `tell_me_when`,
   `context_reply` (only for questions asked of them) and `make_main_agent` (under its claim rules), plus `report_issue` (it changes nothing in Follow-up), and nothing else. An agent that isn't a root agent and is
   linked to a task by its first prompt (`a-hand-off-carries-its-task`) gets `register_pr` and `update_obligation` for
   that one task, and nothing else. `report_send` refuses to send a
   report to the calling agent itself.
