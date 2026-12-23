1194. **A model Settings offers can run a job** (`an-offered-model-can-run-a-job`). Settings → Agents offers every
   model Paseo lists, and some live only in the developer's own CLI setup. A job leaves that setup out, so each CLI
   gets back the part that says where its models live, and nothing else (`server/job-models.ts`): Claude Code's
   endpoint variables and credential helpers from `settings.json`, Codex's `model_provider` (its keys by environment
   variable, never on the command line), and for a Pi model that an extension adds, that one extension. The guard
   never loosens for it: no tools on any of them; the developer's other Pi extensions never load, since each would see
   the material and could change the request; when Follow-up can't tell which one adds the model, the job is refused.
   That one extension still runs its own code and sees the material: it is the developer's way to the model. It loads
   only from Pi 0.68.0, where `--no-tools` covers its tools, and the material never passes through Pi's input, where
   it could be acted on. A credential setting goes to Claude Code in a private file. A prompt never goes to a default
   endpoint because the developer's own couldn't be read: that job fails. A job that fails on its model says which
   model, why, and Settings → Agents (reason `model`). 2026-12-22, a user reported that every job on their Pi
   extension's model failed; Codex and Claude Code had the same gap. Guarded by `tests/offered-models.test.ts`.
