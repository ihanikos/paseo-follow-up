322. **Nothing runs unset** (`nothing-runs-unset`). On the agent reader no read and no model call happens for a source
   the developer hasn't turned on: a recipe starts off there (`briefSources` `defaultsOff`, `BriefSources.gate`), every
   recipe read is limited to servers turned on (`SourceDirectory.tool` asks the reader's `wantedNow`), and the morning's
   background check lists only servers that are on. Viewing never spends: Settings → Connections opening (`briefSourcesRpc`)
   asks only the CLIs' lists (`ListScope` "none") and shows a server no turn has looked at as found, with the CLI's
   health; Codex and Pi list a new server's tools themselves, which takes no model (a-read-needs-no-model); a listing turn runs only on an explicit action (Check sources again lists all, turning a found server on
   lists it) and on the morning check. mcpproxy hosts keep their defaults, as before. Guarded by
   `tests/source-hosts.test.ts`.
