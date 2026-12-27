81. **Sources are read-only** (`sources-are-read-only`). Every outside read (the sweep, New's Linear
   reader, the ranker's chat, calendar and mail, the Summary's issue and thread, Linked's teams, Compass, Ask) goes
   through `SourceDirectory` (server/source-tools.ts), the one place that runs `mcpproxy call` (only `tool-read`, with
   a tool from `mcpproxy tools list --risk read`; a tool whose annotations say it writes is dropped even if the list
   has it) or hands a read to the agent reader (invariant 321), whose reads each agent CLI makes itself,
   with no turn (a-read-needs-no-model). A tool name with a write shape (`WRITE_SHAPE`,
   shared/source-hosts.ts: create, update, send, post…) is never matched, listed, granted or called on either host,
   even when a recipe's pattern would take it. Each call carries only the inputs that tool's schema takes. Two reads don't go through
   mcpproxy and are reads too: a local file a Compass source names (decision R2: Markdown or text, at most 64 KB, opened
   in process only when its modified time or size moved, its path never in a log or an error), and a Compass GitHub
   tracker place's issues (one in-process REST GET, `server/github-api.ts`). Discovery is one call, made
   when a reader first needs a tool and again only when Settings → Connections opens, on Check sources again, on
   the morning run, and before a sweep when the last is over 10 minutes old (invariant 1228; the-brief-has-one-timer); never on its own timer. **Discovery heals itself**
   (`discovery-heals-itself`): a reader whose recipe no server has asks again first, at most once per
   `MISS_REDISCOVER_MS` (10 min), so an upstream down or still connecting at the first discovery (an mcpproxy restart,
   an OAuth refresh, a worker started right after an install) is found once it's back, never a day later; a source
   switched off is not a miss. A failed discovery answers every read with its error for `FAILED_DISCOVERY_MS` (60 s),
   so a down mcpproxy isn't asked on every read; Check sources again always asks. **An AI job that reads outside
   content can only read** (`a-job-that-reads-outside-content-can-only-read`): the text a job reads (a plan artifact,
   a thread, an issue) was written by someone else, so a prompt saying "read only" is not the guard. Every Claude job
   runs under one PreToolUse hook (`server/job-guard.ts`, passed with `--settings`) that refuses any tool call outside
   the job's grant before it runs, whatever `--allowedTools` or the text say; the default grant is nothing and the
   plan reader's (and Settings' title read) is the Artifact tool's `read` only. A refused call is logged by tool and
   action name only (`usage.jsonl` `refused`) and the job still completes on what it read. Codex jobs run in a
   read-only sandbox and only on a Codex whose own request offers no tools (a-codex-job-is-offered-no-tools), Pi jobs with `--no-tools` and nothing of the developer's loaded, and
   OpenCode jobs as an agent whose session denies every permission (`lockedConfig`). Compass's extraction runs only on
   those: with Summaries on any other provider it reads nothing at all and says why (compass-text-is-data). Any other
   provider (ACP agents among them) runs a job as a Paseo agent with its own tools and can't promise otherwise, so a job
   that reads outside content (`outside` on its spec: AI priority, Ask, Compass, the plan reader, the archive review, a Summary with linked
   issues or threads) never starts there: `AiJobs.run` refuses it
   before any runner (`guardedProvider`, reason `unguarded`), the Summary leaves the linked text out and runs on the
   workspace's own work, and Settings → Agents and the source say why in one line. 2026-11-23: the plan reader kept the
   Artifact tool read-only by its prompt alone. Guarded by `tests/brief-sources.test.ts` and
   `tests/job-guard.test.ts` (a fake provider whose model tries publish, update and delete; an outside job on another
   provider never reaches a runner).
