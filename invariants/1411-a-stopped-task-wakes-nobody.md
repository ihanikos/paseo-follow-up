1411. **A stopped task wakes nobody** (`a-stopped-task-wakes-nobody`). A task nothing moves, an agent that went idle without
   a word and a lost background job start no agent's turn. The task's row says since when nothing moves it, and the main
   agent reads the list of such tasks in a turn it had anyway (invariant 984). The switch and its thresholds
   (`enable_task_wakes`, `task_wakes`) are gone: a value an older version saved in agents.json, or one a host still on an
   older version offers, is neither read nor written, and stops no other setting from being saved or synced.
   What a waiting task named and Follow-up saw happen is a fact, not a quiet task
   (`a-waiting-task-wakes-its-own-agent`). 2026-12-27, the developer on removing it, after a dry run whose messages were mostly wrong: "A — Remove it". Guarded by
   `tests/stop-clock.test.ts` and `tests/your-settings-are-the-same-on-every-host.test.ts`
   ([docs/coordination.md](docs/coordination.md#why-a-stopped-task-wakes-nobody)).
