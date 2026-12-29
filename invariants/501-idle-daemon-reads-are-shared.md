501. **Idle daemon reads are shared** (`idle-daemon-reads-are-shared`): one cached read per kind, so the idle worker
   stays well under its request budget (`test:scale`'s 2 a minute; aim at 1 or less); a new idle poll must go through
   it. Paseo's agent, workspace and project lists are `DaemonDirectory`'s (`server/directory.ts`); its plugin list is
   `PluginList`'s (`server/plugin-list.ts`, cached `PLUGIN_LIST_TTL_MS`, concurrent readers join one read, a failed
   read isn't cached and a read that lands late never replaces a newer one). A reader that needs it current (Check
   again, an install's read-back) asks `fresh`; nothing calls the daemon's list methods anywhere else in the worker,
   but `AgentRecords` (`server/agent-records.ts`, `paseo-s-records-come-from-paseo`): its list also holds the archived and
   background agents the directory leaves out, and its readers share one for a minute. An idle worker asks for none, but
   one every half hour while a published page's title is in no chat (every five minutes while those chats are first read).
   A list that failed is asked for again after five minutes by a pass nobody waits for, at once by a read somebody does.
   2026-12-15: four callers read the plugin list on their own and the Progress owner check did so once a minute, ~1
   `plugin.list` a minute, so idle readings sat at the budget's edge (1.8, 2.0) and a client-only PR failed at 2.4.
   Background work that reads the lists during a pass (Summaries) takes the rows in memory (`DaemonDirectory.recent`),
   never the re-read a dirty mark owes: the engine tick does that one, after the burst. A pass with more agents
   to confirm than the agent list has pages takes that list alone, once (`confirmTogether`). 2026-12-22: Summaries re-read
   mid-burst while their failed jobs made workspaces, so one burst cost two full reads (14 requests in 6.7 minutes
   instead of 8, over the budget at 2.2 a minute).
   Guarded by `tests/idle-requests.test.ts` (30 simulated idle minutes of the worker's readers counted per request
   type, a Summaries pass whose jobs make workspaces, and a sweep of the worker's sources for list reads outside their owner) and `test:scale`.
