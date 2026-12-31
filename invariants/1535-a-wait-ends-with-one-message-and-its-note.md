1535. **A wait ends with one message, and the agent's own note in it.** (`a-wait-ends-with-one-message-and-its-note`) An agent that
   asks to be told about PRs (`tell_me_when`: checks, an approval, a merge) hears exactly once: when all of it happened, at once when
   something new goes wrong, or at its limit, with each PR's state and what it said it wanted to do then. What is already so is
   answered in the reply. A problem that was there when it asked, or that it gets as its repair, doesn't end the wait and is never said
   twice, nor is what is left of its failed checks when some pass; another check that fails is, and a merge queue that got going and is stuck again.
   A list of reviews that wasn't read to its end never says "approved". Whether checks are done is judged as in a wait for checks (876.5): a PR with only its stack's own check left is done, never
   "all passed", and a failure the agent knows isn't said again while the rest runs. The wait stays on disk until its message arrived, is judged again right before it goes, and is never dropped silently
   except for an archived agent: when its message is lost it waits again. It never makes a resting workspace active. For a PR a workspace follows it reads nothing of its own: a wait only for a person makes its
   PR due once, then the PR keeps its own cadence. 2026-12-28, the developer: "I want follow-up to notify you automatically on all stuff that need update, like if you
   want to be updated when someone approved a PR, or when a PR is deployed or merged". Guarded by `tests/tell-me-when.test.ts`.
